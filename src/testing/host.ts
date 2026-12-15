/**
 * 测试宿主：把 `HostPort` 的五个端口用内存实现一遍，再起一个真的 node http 服务。
 *
 * 它只给测试与样例域用，不是框架的一部分 —— 框架只认端口，不认这个文件。
 * 之所以要一个「真的」http 而不是打桩：协议握手、路由分派、SSE 与请求体读取
 * 都是契约的一部分，打桩会把它们测成自说自话。
 *
 * 端口之外的 `inspect` / `callTool` / `renderPrompt` / `listen` / `close` 是测试的观测与驱动，
 * 不属于 `HostPort`；宿主适配器（DSH 之类）不会提供它们。
 */
import http from 'node:http'
import type { PromptContext, SessionPort } from '../ports.ts'

/**
 * 内存 KV：满足 `KV` 端口，语义与持久存储一致（按 key 存整条记录）。
 */
export function createMemoryStore(name: string): import('../ports.ts').KV & { name: string } {
  const data: Map<string, unknown> = new Map()
  return {
    name,
    get: (key) => data.get(key),
    put: async (key, value) => {
      data.set(key, value)
    },
    entries: () => [...data.entries()],
    get size() {
      return data.size
    },
    close: async () => {
      data.clear()
    },
  }
}

export interface TestHostPortOptions {
  policyFor?: SessionPort['policyFor']
  canAccess?: SessionPort['canAccess']
  /** 栅栏；返回 true 表示这次请求已被拒绝 */
  fence?: (req: any, res: any) => boolean
  /** 让 `store.open` 失败，用来验证「未就绪」路径 */
  storeUnavailable?: boolean
  /** 会话 id 前缀，默认 `s-` */
  sessionPrefix?: string
}


export function createTestHostPort(options: TestHostPortOptions = {}) {
  const fence = options.fence ?? (() => false)
  const sessionPrefix = options.sessionPrefix ?? 's-'
  const sessions: Map<string, { id: string, title: string, workspace: string, createdAt: string }> = new Map()
  const tools: Map<string, { name: string, description: string, parameters: Record<string, unknown>, execute: (args: Record<string, unknown>, exec: unknown) => Promise<unknown> }> = new Map()
  const promptSections: {
    name: string
    order: number
    prepare?: (context: PromptContext) => void | Promise<void>
    text: (context: PromptContext) => string
  }[] = []
  const routes: Map<string, (req: any, res: any) => Promise<void>> = new Map()
  const stores: Map<string, import('../ports.ts').KV> = new Map()
  let forSession: (sessionId: string) => string[] = () => []
  let restricted: string[]|null = null
  const fenceCalls: string[] = []
  let sessionCounter = 0
  let callCounter = 0

  const server = http.createServer((req, res) => {
    void dispatch(req, res)
  })

  async function dispatch(req: any, res: any) {
    const url = new URL(String(req.url ?? '/'), 'http://localhost')
    // 最长前缀优先：领域可以在同一个宿主上挂多套前缀
    const matched = [...routes.entries()]
      .sort((left, right) => right[0].length - left[0].length)
      .find(([prefix]) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
    if (matched === undefined) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, code: 'unknown-route', message: `宿主没有挂这个路由：${url.pathname}`, data: null }))
      return
    }
    try {
      await matched[1](req, res)
    } catch (error) {
      if (res.headersSent) {
        res.end()
        return
      }
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, code: 'host-error', message: String( (error as any)?.message ?? error), data: null }))
    }
  }

  return {
    // ───────────── 端口（框架只认这一段） ─────────────
    session: {
      // 单用户测试宿主只认自己创建的会话；测试可注入更细的访问者规则。
      policyFor(sessionId: string) {
        if (!sessions.has(sessionId)) return null
        return options.policyFor ? options.policyFor(sessionId) : { tools: 'all' as const }
      },
      canAccess(req: any, sessionId: string, accountId: string) {
        return sessions.has(sessionId) && (!options.canAccess || options.canAccess(req, sessionId, accountId))
      },
      create: async ({ title, workspace }: { title: string, workspace: string }): Promise<string> => {
        sessionCounter += 1
        const id = `${sessionPrefix}${sessionCounter}`
        sessions.set(id, { id, title, workspace, createdAt: new Date().toISOString() })
        return id
      },
      currentOf: (exec: unknown): string|null => {
        if (exec === null || typeof exec !== 'object') return null
        const id =  (exec as { sessionId?: unknown }).sessionId
        return typeof id === 'string' && id !== '' ? id : null
      },
    },
    tools: {
      register: (spec: { name: string, description: string, parameters: Record<string, unknown>, execute: (args: Record<string, unknown>, exec: unknown) => Promise<unknown> }) => {
        if (tools.has(spec.name)) throw new Error(`工具重名：${spec.name}`)
        tools.set(spec.name, spec)
      },
      restrict: (allow: string[], resolve: typeof forSession) => {
        forSession = resolve
        restricted = [...allow]
      },
    },
    prompt: {
      register: (section: {
        name: string
        order: number
        prepare?: (context: PromptContext) => void | Promise<void>
        text: (context: PromptContext) => string
      }) => {
        promptSections.push(section)
      },
    },
    http: {
      route: (prefix: string, handler: (req: any, res: any) => Promise<void>): () => void => {
        const key = prefix.replace(/\/+$/, '')
        routes.set(key, handler)
        return () => {
          routes.delete(key)
        }
      },
      fence: (req: any, res: any): boolean => {
        fenceCalls.push(String(req.url ?? ''))
        return fence(req, res)
      },
    },
    store: {
      open: async (spec: { name: string, version: number }): Promise<import('../ports.ts').KV> => {
        if (options.storeUnavailable === true) throw new Error('存储不可用（测试注入）')
        const store = createMemoryStore(spec.name)
        stores.set(spec.name, store)
        return store
      },
    },

    // ───────────── 观测与驱动（测试专用，不属于端口） ─────────────
    inspect: {
      sessions,
      tools,
      promptSections,
      routes,
      stores,
      fenceCalls,
      restricted: (sessionId?: string) => sessionId === undefined ? restricted : forSession(sessionId),
    },
    /**
     * 像模型那样调一次已注册的工具。
     */
    callTool: async (
      name: string,
      args: Record<string, unknown> = {},
      sessionId: string|null = null,
      callId?: string,
      contextRef?: string,
    ): Promise<any> => {
      const spec = tools.get(name)
      if (spec === undefined) throw new Error(`宿主没有注册工具：${name}`)
      callCounter += 1
      const stableCallId = callId?.trim() || `call-${callCounter}`
      const result = await spec.execute(args, {
        sessionId, callId: stableCallId,
        ...(contextRef ? { contextRef } : {}),
      })
      return result && typeof result === 'object' && !Array.isArray(result)
        ? { ...result, callId: stableCallId }
        : result
    },
    /**
     * 按 order 拼出这条会话实际注入的提示段。
     */
    renderPrompt: (sessionId: string|null): string =>
      [...promptSections]
        .sort((left, right) => left.order - right.order)
        .map((section) => section.text({ sessionId }))
        .filter((text) => text !== '')
        .join('\n\n'),
    /**
     * 起服务。不给端口就用系统分配的临时端口（测试默认），给端口则按端口起（开发运行用）。
     */
    listen: async (preferredPort: number = 0): Promise<{ url: string, close: () => Promise<void> }> => {
      await new Promise((resolve) => {
        server.listen(preferredPort, '127.0.0.1', () => resolve(undefined))
      })
      const address = server.address()
      const port = address !== null && typeof address === 'object' ? address.port : 0
      return { url: `http://127.0.0.1:${port}`, close }
    },
    close,
  }

  async function close(): Promise<void> {
    for (const [, store] of stores) await store.close()
    stores.clear()
    // SSE 长连接会吊住 close：先把活着的连接收掉
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(() => resolve(undefined)))
  }
}

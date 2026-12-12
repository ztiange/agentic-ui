// @ts-check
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

/**
 * 内存 KV：满足 `KV` 端口，语义与持久存储一致（按 key 存整条记录）。
 * @param {string} name
 * @returns {import('../ports.mjs').KV & { name: string }}
 */
export function createMemoryStore(name) {
  /** @type {Map<string, unknown>} */
  const data = new Map()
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

/**
 * @typedef {object} TestHostPortOptions
 * @property {(req: any, res: any) => boolean} [fence] 栅栏；返回 true 表示这次请求已被拒绝
 * @property {boolean} [storeUnavailable] 让 `store.open` 失败，用来验证「未就绪」路径
 * @property {string} [sessionPrefix] 会话 id 前缀，默认 `s-`
 */

/**
 * @param {TestHostPortOptions} [options]
 */
export function createTestHostPort(options = {}) {
  const fence = options.fence ?? (() => false)
  const sessionPrefix = options.sessionPrefix ?? 's-'
  /** @type {Map<string, { id: string, title: string, workspace: string, createdAt: string }>} */
  const sessions = new Map()
  /** @type {Map<string, { name: string, description: string, parameters: Record<string, unknown>, execute: (args: Record<string, unknown>, exec: unknown) => Promise<unknown> }>} */
  const tools = new Map()
  /** @type {{ name: string, order: number, text: (context: { sessionId: string | null }) => string }[]} */
  const promptSections = []
  /** @type {Map<string, (req: any, res: any) => Promise<void>>} */
  const routes = new Map()
  /** @type {Map<string, import('../ports.mjs').KV>} */
  const stores = new Map()
  /** @type {string[]|null} */
  let restricted = null
  /** @type {string[]} */
  const fenceCalls = []
  let sessionCounter = 0

  const server = http.createServer((req, res) => {
    void dispatch(req, res)
  })

  /**
   * @param {any} req
   * @param {any} res
   */
  async function dispatch(req, res) {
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
      res.end(JSON.stringify({ ok: false, code: 'host-error', message: String(/** @type {any} */ (error)?.message ?? error), data: null }))
    }
  }

  return {
    // ───────────── 端口（框架只认这一段） ─────────────
    session: {
      /**
       * @param {{ title: string, workspace: string }} input
       * @returns {Promise<string>}
       */
      create: async ({ title, workspace }) => {
        sessionCounter += 1
        const id = `${sessionPrefix}${sessionCounter}`
        sessions.set(id, { id, title, workspace, createdAt: new Date().toISOString() })
        return id
      },
      /**
       * @param {unknown} exec
       * @returns {string|null}
       */
      currentOf: (exec) => {
        if (exec === null || typeof exec !== 'object') return null
        const id = /** @type {{ sessionId?: unknown }} */ (exec).sessionId
        return typeof id === 'string' && id !== '' ? id : null
      },
    },
    tools: {
      /**
       * @param {{ name: string, description: string, parameters: Record<string, unknown>, execute: (args: Record<string, unknown>, exec: unknown) => Promise<unknown> }} spec
       */
      register: (spec) => {
        if (tools.has(spec.name)) throw new Error(`工具重名：${spec.name}`)
        tools.set(spec.name, spec)
      },
      /** @param {string[]} allow */
      restrict: (allow) => {
        restricted = [...allow]
      },
    },
    prompt: {
      /** @param {{ name: string, order: number, text: (context: { sessionId: string | null }) => string }} section */
      register: (section) => {
        promptSections.push(section)
      },
    },
    http: {
      /**
       * @param {string} prefix
       * @param {(req: any, res: any) => Promise<void>} handler
       * @returns {() => void}
       */
      route: (prefix, handler) => {
        const key = prefix.replace(/\/+$/, '')
        routes.set(key, handler)
        return () => {
          routes.delete(key)
        }
      },
      /**
       * @param {any} req
       * @param {any} res
       * @returns {boolean}
       */
      fence: (req, res) => {
        fenceCalls.push(String(req.url ?? ''))
        return fence(req, res)
      },
    },
    store: {
      /**
       * @param {{ name: string, version: number }} spec
       * @returns {Promise<import('../ports.mjs').KV>}
       */
      open: async (spec) => {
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
      restricted: () => restricted,
    },
    /**
     * 像模型那样调一次已注册的工具。
     * @param {string} name
     * @param {Record<string, unknown>} [args]
     * @param {string|null} [sessionId]
     * @returns {Promise<any>}
     */
    callTool: async (name, args = {}, sessionId = null) => {
      const spec = tools.get(name)
      if (spec === undefined) throw new Error(`宿主没有注册工具：${name}`)
      return spec.execute(args, { sessionId })
    },
    /**
     * 按 order 拼出这条会话实际注入的提示段。
     * @param {string|null} sessionId
     * @returns {string}
     */
    renderPrompt: (sessionId) =>
      [...promptSections]
        .sort((left, right) => left.order - right.order)
        .map((section) => section.text({ sessionId }))
        .filter((text) => text !== '')
        .join('\n\n'),
    /**
     * 起服务。不给端口就用系统分配的临时端口（测试默认），给端口则按端口起（开发运行用）。
     * @param {number} [preferredPort]
     * @returns {Promise<{ url: string, close: () => Promise<void> }>}
     */
    listen: async (preferredPort = 0) => {
      await new Promise((resolve) => {
        server.listen(preferredPort, '127.0.0.1', () => resolve(undefined))
      })
      const address = server.address()
      const port = address !== null && typeof address === 'object' ? address.port : 0
      return { url: `http://127.0.0.1:${port}`, close }
    },
    close,
  }

  /** @returns {Promise<void>} */
  async function close() {
    for (const [, store] of stores) await store.close()
    stores.clear()
    // SSE 长连接会吊住 close：先把活着的连接收掉
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(() => resolve(undefined)))
  }
}

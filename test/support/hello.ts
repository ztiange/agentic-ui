/**
 * 测试脚手架：把样例域、测试宿主与框架 host 装配起来并起一个真的 http 服务。
 *
 * 这里不做任何断言 —— 断言在各个测试文件里。脚手架只负责「按契约装配」，
 * 这样每个测试文件读起来都是「准备 → 动作 → 检查」，不必重复装配细节。
 */
import { createAgenticHost } from '../../src/index.ts'
import { createTestHostPort } from '../../src/testing/host.ts'
import { createHelloDomain } from '../fixtures/tickets/adapter.ts'
import { ticketPlugins } from '../fixtures/tickets/plugin.ts'
import { SURFACES } from '../fixtures/tickets/registry.ts'

/** 测试用的工作区目录：测试宿主不落盘，只要非空即可。 */
export const WORKSPACE = '/tmp/hello-workspace'

export interface StartOptions {
  /** 保留旧装配方式用于契约对照。 */
  composition?: 'plugins' | 'adapter'
  domain?: import('../fixtures/tickets/adapter.ts').HelloDomainOptions
  port?: import('../../src/testing/host.ts').TestHostPortOptions
  /** 传空串可验证「未配置工作区」 */
  workspace?: string
  patchAdapter?: (adapter: import('../../src/ports.ts').DomainAdapter) => import('../../src/ports.ts').DomainAdapter
}


export async function startHello(options: StartOptions = {}) {
  const domain = createHelloDomain(options.domain)
  const port = createTestHostPort(options.port)
  const events: any[] = []
  const adapter = options.patchAdapter === undefined ? domain.adapter : options.patchAdapter(domain.adapter)

  const host = createAgenticHost({
    ...(options.composition === 'adapter' ? { registry: SURFACES, adapter } : { plugins: ticketPlugins(adapter) }),
    now: options.domain?.now,
    host: port,
    workspace: options.workspace ?? WORKSPACE,
    onEvent: (event) => {
      events.push(event)
    },
  })
  const dispose = host.mount()
  const { url, close } = await port.listen()
  const unboundSessionId = await port.session.create({ title: '菜单页会话', workspace: WORKSPACE })

  return {
    domain,
    port,
    host,
    url,
    events,
    unboundSessionId,
    /** 交给 `verifyInvariants` 的 fixture：全部取自契约与样例域，不手写第二套。 */
    fixture: {
      baseUrl: url,
      accountId: domain.accountId,
      taskId: domain.sample.taskId,
      otherTaskId: domain.sample.otherTaskId,
      unboundSessionId,
      proposal: domain.sample.proposal,
      confirm: domain.sample.confirm,
      calls: domain.calls,
      events: () => events,
      registeredTools: () => [...port.inspect.tools.keys()],
      restrictedTools: () => port.inspect.restricted(),
    },
    stop: async () => {
      await dispose()
      await close()
    },
  }
}

export async function callJson(baseUrl: string, path: string, options: { method?: string, body?: unknown, headers?: Record<string, string> } = {}): Promise<{ status: number, body: any }> {
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  let body: any = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      body = { raw: text }
    }
  }
  return { status: response.status, body }
}

/**
 * 给一个可能永远不返回的等待加上时限：契约测试宁可失败，也不要挂住。
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>|undefined
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, guard]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/**
 * 从 SSE 流里读一条 `data:` 事件（注释行与心跳跳过）。
 */
export async function readSseEvent(reader: ReadableStreamDefaultReader<Uint8Array>, state: { buffer: string }): Promise<Record<string, any>> {
  const decoder = new TextDecoder()
  for (;;) {
    const index = state.buffer.indexOf('\n\n')
    if (index >= 0) {
      const chunk = state.buffer.slice(0, index)
      state.buffer = state.buffer.slice(index + 2)
      if (chunk.startsWith('data: ')) return JSON.parse(chunk.slice(6))
      continue
    }
    const { done, value } = await reader.read()
    if (done) throw new Error('SSE 连接提前结束')
    state.buffer += decoder.decode(value, { stream: true })
  }
}

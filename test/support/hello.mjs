// @ts-check
/**
 * 测试脚手架：把样例域、测试宿主与框架 host 装配起来并起一个真的 http 服务。
 *
 * 这里不做任何断言 —— 断言在各个测试文件里。脚手架只负责「按契约装配」，
 * 这样每个测试文件读起来都是「准备 → 动作 → 检查」，不必重复装配细节。
 */
import { createAgenticHost } from '../../src/index.mjs'
import { createTestHostPort } from '../../src/testing/host.mjs'
import { createHelloDomain } from '../fixtures/tickets/adapter.mjs'
import { SURFACES } from '../fixtures/tickets/registry.mjs'

/** 测试用的工作区目录：测试宿主不落盘，只要非空即可。 */
export const WORKSPACE = '/tmp/hello-workspace'

/**
 * @typedef {object} StartOptions
 * @property {import('../fixtures/tickets/adapter.mjs').HelloDomainOptions} [domain]
 * @property {import('../../src/testing/host.mjs').TestHostPortOptions} [port]
 * @property {string} [workspace] 传空串可验证「未配置工作区」
 * @property {(adapter: import('../../src/ports.mjs').DomainAdapter) => import('../../src/ports.mjs').DomainAdapter} [patchAdapter]
 */

/**
 * @param {StartOptions} [options]
 */
export async function startHello(options = {}) {
  const domain = createHelloDomain(options.domain)
  const port = createTestHostPort(options.port)
  /** @type {any[]} */
  const events = []
  const adapter = options.patchAdapter === undefined ? domain.adapter : options.patchAdapter(domain.adapter)

  const host = createAgenticHost({
    registry: SURFACES,
    adapter,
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

/**
 * @param {string} baseUrl
 * @param {string} path
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [options]
 * @returns {Promise<{ status: number, body: any }>}
 */
export async function callJson(baseUrl, path, options = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  /** @type {any} */
  let body = null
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
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} message
 * @returns {Promise<T>}
 */
export function withTimeout(promise, ms, message) {
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, guard]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/**
 * 从 SSE 流里读一条 `data:` 事件（注释行与心跳跳过）。
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader
 * @param {{ buffer: string }} state
 * @returns {Promise<Record<string, any>>}
 */
export async function readSseEvent(reader, state) {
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

/** 任务绑定是工作流唯一的持久状态。所有反查都限制在当前域和账号内。 */
import { AgenticError, CODES } from '../protocol.ts'
import type { BindingRecord, DomainAdapter, HostPort, KV, TaskRef } from '../ports.ts'

const MAX_SESSIONS_PER_TASK = 100

export function createBindings({ host, adapter, workspace, now, logger }: {
  host: Pick<HostPort, 'session' | 'store'>
  adapter: Pick<DomainAdapter, 'namespace' | 'fingerprintOf'>
  workspace: string
  now: () => number
  logger?: { warn?: (message: string) => void }
}) {
  let store: KV | null = null
  let startupError: AgenticError | null = null
  const runSerial = createKeyedQueue()
  const claimSession = createKeyedQueue()

  async function start() {
    try {
      store = await host.store.open({ name: `${adapter.namespace}_binding`, version: 1 })
    } catch (error) {
      startupError = new AgenticError(
        503,
        CODES.storageUnavailable,
        `打开绑定存储失败：${error instanceof Error ? error.message : String(error)}`,
      )
      logger?.warn?.(`agentic: host 未就绪：${startupError.message}`)
    }
  }

  function bindingKeyOf(accountId: string, taskId: string) {
    return `${adapter.namespace}\u0000${accountId}\u0000${taskId}`
  }

  function requireStore() {
    if (store === null) {
      throw startupError ?? new AgenticError(500, CODES.notReady, 'host 尚未就绪')
    }
    return store
  }

  /**
   * 按会话反查绑定。必须带身份范围：缺范围一律不返回结果（fail closed），
   * 否则会把别的账号、别的后端命名空间下的绑定当成自己的。
   */
  function lookupSession(sessionId: string, scope: { accountId: string, namespace: string }|null): BindingRecord|undefined {
    if (!scope?.accountId || scope.namespace !== adapter.namespace || !sessionId) return undefined
    for (const [, raw] of requireStore().entries()) {
      const record = raw as BindingRecord
      if (record.accountId !== scope.accountId || record.namespace !== scope.namespace) continue
      if (record.defaultSessionId === sessionId) return record
      if (Array.isArray(record.sessions) && record.sessions.some((item) => item.sessionId === sessionId)) {
        return record
      }
    }
    return undefined
  }

  /**
   * 收敛：一个任务有且只有一条绑定、一个默认会话，且指纹与当前任务一致、会话落在当前工作区上。
   */
  async function ensure({ accountId, task }: { accountId: string, task: TaskRef }) {
    if (workspace === '') {
      throw new AgenticError(503, CODES.workspaceNotConfigured, '未配置工作区目录：不能为任务建会话')
    }
    const key = bindingKeyOf(accountId, task.id)
    return runSerial(key, async () => {
      const fingerprint = adapter.fingerprintOf(task)
      const existing = forTask(accountId, task.id)
      if (existing !== undefined && existing.fingerprint === fingerprint && existing.workspace === workspace) {
        return { binding: existing, created: false }
      }
      if (existing && existing.sessions.length >= MAX_SESSIONS_PER_TASK) {
        throw new AgenticError(409, 'too-many-sessions', `任务 ${task.id} 的会话数已达上限`)
      }
      const label = sessionTitleOf(task)
      const sessionId = await host.session.create({ title: label, workspace })
      const stamp = new Date(now()).toISOString()
      const next: BindingRecord = {
        namespace: adapter.namespace,
        accountId,
        taskId: task.id,
        fingerprint,
        label,
        defaultSessionId: sessionId,
        sessions:
          existing === undefined
            ? [{ sessionId, origin: 'ensure', createdAt: stamp }]
            : [...existing.sessions, { sessionId, origin: 'ensure', createdAt: stamp }],
        supersededFingerprint: existing === undefined ? null : existing.fingerprint,
        workspace,
        createdAt: existing === undefined ? stamp : existing.createdAt,
        updatedAt: stamp,
      }
      await requireStore().put(key, next)
      return { binding: next, created: true }
    })
  }

  /**
   * 把用户新建的会话挂到当前任务下（不改默认会话，不重绑别的任务）。
   */
  async function attach({ accountId, task, sessionId }: { accountId: string, task: TaskRef, sessionId: string }) {
    if (workspace === '') {
      throw new AgenticError(503, CODES.workspaceNotConfigured, '未配置工作区目录：不能挂会话')
    }
    const key = bindingKeyOf(accountId, task.id)
    return runSerial(key, async () => {
      const current = forTask(accountId, task.id)
      if (current === undefined) {
        throw new AgenticError(409, 'not-bound', '该任务还没有默认会话，请先选择任务再新建会话')
      }
      if (current.fingerprint !== adapter.fingerprintOf(task)) {
        throw new AgenticError(409, 'binding-stale', '任务已变化（指纹不符），请重新选择任务')
      }
      if (current.workspace !== workspace) {
        throw new AgenticError(409, 'binding-stale', '任务已变化（工作区已切换），请重新选择任务')
      }
      if (current.sessions.some((item) => item.sessionId === sessionId)) {
        return { binding: current, added: false }
      }
      const owner = lookupSession(sessionId, { accountId, namespace: adapter.namespace })
      if (owner !== undefined && owner.taskId !== task.id) {
        throw new AgenticError(409, 'session-bound-elsewhere', `会话已属于任务 ${owner.taskId}，不能重绑到任务 ${task.id}`)
      }
      if (current.sessions.length >= MAX_SESSIONS_PER_TASK) {
        throw new AgenticError(409, 'too-many-sessions', `任务 ${task.id} 的会话数已达上限`)
      }
      const stamp = new Date(now()).toISOString()
      const next: BindingRecord = {
        ...current,
        sessions: [...current.sessions, { sessionId, origin: 'new', createdAt: stamp }],
        updatedAt: stamp,
      }
      await requireStore().put(key, next)
      return { binding: next, added: true }
    })
  }

  function forTask(accountId: string, taskId: string) {
    return requireStore().get(bindingKeyOf(accountId, taskId)) as BindingRecord | undefined
  }

  function list(accountId: string) {
    return requireStore().entries()
      .map(([, raw]) => raw as BindingRecord)
      .filter(record => record.accountId === accountId && record.namespace === adapter.namespace)
  }

  return {
    start,
    async close() {
      const current = store
      store = null
      await current?.close()
    },
    get startupError() { return startupError },
    get isOpen() { return store !== null },
    count: () => store?.size ?? 0,
    list, forTask, ensure, lookupSession,
    // 同一会话并发挂到不同任务时，也必须等前一次 put 完成再核对归属。
    attach: (request: Parameters<typeof attach>[0]) =>
      claimSession(JSON.stringify([request.accountId, request.sessionId]), () => attach(request)),
  }
}

/**
 * 按键串行化的队列：只保证同键不交错，不排队不同键。
 */
export function createKeyedQueue() {
  const tails: Map<string, Promise<void>> = new Map()
  return function run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = tails.get(key) ?? Promise.resolve()
    const next = previous.then(task, task)
    const guard = next.then(
      () => {},
      () => {},
    )
    tails.set(key, guard)
    void guard.then(() => {
      if (tails.get(key) === guard) tails.delete(key)
    })
    return next
  }
}

function sessionTitleOf(task: TaskRef): string {
  const flat = String(task.title ?? '').replace(/\s+/g, ' ').trim()
  const chars = [...flat]
  if (chars.length <= 60) return flat === '' ? `任务 ${task.id}` : flat
  return `${chars.slice(0, 59).join('')}…`
}

/**
 * 框架 host：把登记、领域适配器与宿主端口装配成一个可运行的协调器。
 *
 * 它只做协调，不做业务裁决：
 * - 打开（`openSurface`）只导航，零业务写；
 * - 草稿（`proposeSurface`）只进界面本地状态，零业务写；
 * - 落锤（`confirm`）必须落在会话绑定任务的办理对象上，且要有服务端摘要 + 一次性确认句柄。
 *
 * 三条边界都由结构保证，而不是靠调用方自觉：
 * - 模型工具面只有「领域只读工具」与「登记派生的界面工具」两类，框架没有注册写工具的入口；
 * - 后端确认凭据只留 host 内存，浏览器与模型只拿到一次性句柄；
 * - 绑定按 `namespace\0accountId\0taskId` 分键，任何按会话反查都必须带身份范围，缺范围不返回结果。
 */
import { AgenticError, CODES } from './protocol.ts'
import { createRuntime, type RouteRequest, type RuntimeOptions } from './runtime.ts'
import { methodNotAllowed, readJsonBody, requireText } from './http.ts'
import { validateDomainAdapter, validateHostPort } from './ports.ts'
import { composeSurfacePlugins, type SurfacePluginsOptions } from './plugin.ts'
import { createBindings } from './workflow/bindings.ts'
import { createProposals } from './workflow/proposals.ts'
import { createConfirmations } from './workflow/confirmations.ts'

export { createKeyedQueue } from './workflow/bindings.ts'

export type BindingRecord = import('./ports.ts').BindingRecord

export type TaskDetail = import('./ports.ts').TaskDetail

export type NavigateTarget = import('./ports.ts').NavigateTarget

export type ObjectRef = import('./ports.ts').ObjectRef

export type Surface = import('./registry.ts').Surface

export interface AgenticHostOptions extends RuntimeOptions {
  /** 领域登记的界面清单；与 `adapter` 成对使用 */
  registry?: unknown
  /** 领域适配器；与 `registry` 成对使用 */
  adapter?: unknown
  /** 面插件组合（`composeSurfacePlugins` 的选项）；给了它就代替 registry + adapter */
  plugins?: SurfacePluginsOptions
  /** 宿主端口 */
  host: unknown
  /** 会话落点目录；空串表示未配置（此时拒绝建会话） */
  workspace: string
  logger?: { warn?: (message: string) => void }
}

export type AgenticHost = ReturnType<typeof createAgenticHost>

export function createAgenticHost(options: AgenticHostOptions) {
  // 组合根在这里收口：宿主只声明用哪些插件，登记与适配器成对产生，不会各写一份再分叉
  const composed = options.plugins === undefined ? null : composeSurfacePlugins(options.plugins)
  const adapter = validateDomainAdapter(composed === null ? options.adapter : composed.adapter)
  const host = validateHostPort(options.host)
  const workspace = typeof options.workspace === 'string' ? options.workspace : ''
  const now = options.now ?? (() => Date.now())
  const bindings = createBindings({ host, adapter, workspace, now, logger: options.logger })
  const contexts = new Map<string, TaskDetail>()

  const runtime = createRuntime({
    options, host, adapter,
    registry: composed === null ? options.registry : composed.registry,
    collisionCode: composed === null ? 'bad-adapter' : CODES.badPlugin,
    workflow: {
      workspace,
      start: bindings.start,
      async close() {
        proposals.clear()
        confirmations.clear()
        contexts.clear()
        await bindings.close()
      },
      get startupError() { return bindings.startupError },
      contextOf,
      proposeSurface: (id, request) => proposals.proposeSurface(id, request),
      taskSectionOf,
      dispatch,
    },
  })
  const { ui, canAccess, authorizedSession, guarded, unknownRoute } = runtime
  const { ensure, attach, lookupSession } = bindings
  const proposals = createProposals({ runtime, contextOf, validateDraft: adapter.validateDraft?.bind(adapter) })
  const confirmations = createConfirmations({
    runtime, now, bindingFor, detailOf, contexts,
    sessionAllowed: id => Boolean(host.session.policyFor(id)),
    execute: input => adapter.execute(input),
  })
  const { proposeSurface, settleProposal } = proposals
  const { confirm } = confirmations

  function bindingFor(sessionId: string, accountId: string) {
    return lookupSession(sessionId, { accountId, namespace: adapter.namespace })
  }

  async function detailOf(taskId: string) {
    const detail = normalizeDetail(await adapter.tasks.detail(taskId))
    if (detail.task.id !== taskId) {
      throw new AgenticError(409, CODES.taskNotBound, '领域返回的任务与请求不一致')
    }
    return detail
  }

  function visibleBinding(req: any, binding: BindingRecord) {
    return {
      ...publicBindingOf(binding),
      sessions: binding.sessions.filter(({ sessionId }) => canAccess(req, sessionId, binding.accountId)),
    }
  }

  /**
   * 可达条件：按登记核对任务类型与对象类型。
   */
  function requireApplicable(surface: Surface, detail: TaskDetail) {
    const taskTypes = surface.appliesTo?.taskTypes
    if (taskTypes !== undefined && !taskTypes.includes(detail.task.type)) {
      throw new AgenticError(
        409,
        CODES.surfaceNotApplicable,
        `「${surface.title}」只适用于 ${taskTypes.join(' / ')} 任务，当前是 ${detail.task.type}`,
      )
    }
    const objectTypes = surface.appliesTo?.objectTypes
    if (objectTypes !== undefined && (detail.target === null || !objectTypes.includes(detail.target.type))) {
      throw new AgenticError(
        409,
        CODES.surfaceNotApplicable,
        `「${surface.title}」只适用于 ${objectTypes.join(' / ')} 对象，当前任务没有这类办理对象`,
      )
    }
  }

  async function contextOf(id: string, accountId: string, surface: Surface) {
    const binding = bindingFor(id, accountId) ?? null
    let detail: TaskDetail|null = null
    if (surface.scope === 'task') {
      if (binding === null) {
        throw new AgenticError(409, CODES.sessionNotBound, '这条会话没有绑定任务：先让用户选中任务，再打开这个面')
      }
      detail = await detailOf(binding.taskId)
      requireApplicable(surface, detail)
    }
    return { binding, detail }
  }

  /**
   * 会话 → 注入给模型的任务上下文段。同步返回：事实快照在 select 时已读好。
   * 没绑定的会话返回空串 —— 菜单页会话不该带着上一条任务的上下文。
   */
  function taskSectionOf(sessionId: string|null): string {
    const id = typeof sessionId === 'string' ? sessionId : ''
    if (id === '' || !bindings.isOpen || !host.session.policyFor(id)) return ''
    const identity = runtime.cachedIdentity
    const binding = bindingFor(id, identity?.accountId ?? '')
    if (binding === undefined) return ''
    const snapshot = contexts.get(id) ?? null
    if (adapter.renderContext !== undefined) {
      return adapter.renderContext({ binding, snapshot })
    }
    return renderContext(binding, snapshot)
  }

  async function dispatch({ req, res, pathname, method, head, tail, leaf }: RouteRequest) {
    if (head === 'tasks' && leaf) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET')
      return guarded(req, res, async () => {
        const items = await adapter.tasks.list()
        return { body: { ok: true, items: items.map(normalizeTask) } }
      })
    }
    if (head === 'tasks' && tail !== undefined) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET')
      const taskId = decodeURIComponent(tail)
      return guarded(req, res, async () => {
        const detail = await detailOf(taskId)
        return { body: { ok: true, detail } }
      })
    }
    if (head === 'select' && leaf) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      return guarded(req, res, async ({ identity }) => {
        const body = await readJsonBody(req)
        const taskId = requireText(body.taskId, 'taskId')
        const detail = await detailOf(taskId)
        const { binding, created } = await ensure({ accountId: identity.accountId, task: detail.task })
        authorizedSession(req, binding.defaultSessionId, identity.accountId)
        contexts.set(binding.defaultSessionId, detail)
        return { body: { ok: true, detail, binding: visibleBinding(req, binding), sessionId: binding.defaultSessionId, created } }
      })
    }
    if (head === 'bind' && leaf) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      return guarded(req, res, async ({ identity }) => {
        const body = await readJsonBody(req)
        const taskId = requireText(body.taskId, 'taskId')
        const sessionId = authorizedSession(req, body.sessionId, identity.accountId)
        const detail = await detailOf(taskId)
        const existing = bindings.forTask(identity.accountId, taskId)
        if (existing) authorizedSession(req, existing.defaultSessionId, identity.accountId)
        const { binding, added } = await attach({ accountId: identity.accountId, task: detail.task, sessionId })
        return { body: { ok: true, binding: visibleBinding(req, binding), added } }
      })
    }
    if (head === 'bindings' && leaf) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET')
      return guarded(req, res, async ({ identity }) => ({
        body: {
          ok: true,
          items: bindings.list(identity.accountId)
            .filter((record) => canAccess(req, record.defaultSessionId, identity.accountId))
            .map((record) => visibleBinding(req, record)),
        },
      }))
    }
    if (head === 'proposals' && tail === 'settle') {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      return guarded(req, res, async ({ identity }) => {
        const body = await readJsonBody(req)
        const sessionId = authorizedSession(req, body.sessionId, identity.accountId)
        settleProposal(sessionId, requireText(body.proposalId, 'proposalId'), body.outcome)
        return { body: { ok: true } }
      })
    }
    if (head === 'confirm' && leaf) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      return guarded(req, res, async ({ identity }) => {
        const body = await readJsonBody(req)
        const sessionId = authorizedSession(req, body.sessionId, identity.accountId)
        const input = body.input === undefined || body.input === null ? {} : body.input
        if (typeof input !== 'object' || Array.isArray(input)) {
          throw new AgenticError(400, CODES.badRequest, '落锤输入必须是对象')
        }
        return {
          body: await confirm({
            sessionId,
            taskId: requireText(body.taskId, 'taskId'),
            action: requireText(body.action, 'action'),
            input: input as Record<string, unknown>,
            confirmationId: body.confirmationId,
          }, req),
        }
      })
    }
    unknownRoute(res, pathname)
  }

  return {
    ...ui,
    routes: runtime.allRoutes,
    proposeSurface,
    settleProposal,
    confirm: (request: Parameters<typeof confirm>[0]) => confirm(request),
    taskSectionOf,
    lookupSession,
    /** 诊断用：当前绑定条数（不暴露给浏览器）。 */
    bindingCount: bindings.count,
    /** 诊断用：未兑现的确认句柄数。 */
    pendingConfirmations: confirmations.count,
  }
}

// ───────────────────────── 纯函数 ─────────────────────────

function normalizeTask(raw: unknown): import('./ports.ts').TaskRef {
  if (raw === null || typeof raw !== 'object') {
    throw new AgenticError(502, CODES.domainError, '任务清单里有非对象条目')
  }
  const item =  (raw as Record<string, any>)
  if (typeof item.id !== 'string' || item.id === '') {
    throw new AgenticError(502, CODES.domainError, '任务缺少字符串 id')
  }
  if (typeof item.type !== 'string' || item.type === '') {
    throw new AgenticError(502, CODES.domainError, `任务 ${item.id} 缺少 type`)
  }
  return {
    id: item.id,
    type: item.type,
    title: typeof item.title === 'string' ? item.title : item.id,
    status: typeof item.status === 'string' ? item.status : null,
    since: typeof item.since === 'string' ? item.since : null,
    target: normalizeObjectRef(item.target),
  }
}

function normalizeObjectRef(raw: unknown): ObjectRef|null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'object' || typeof ( (raw as any).type) !== 'string' || typeof ( (raw as any).id) !== 'string') {
    throw new AgenticError(502, CODES.domainError, '对象引用必须同时给出字符串 type 与 id')
  }
  return { type:  (raw as any).type, id:  (raw as any).id }
}

function normalizeDetail(raw: unknown): TaskDetail {
  if (raw === null || typeof raw !== 'object') {
    throw new AgenticError(502, CODES.domainError, '任务详情不是对象')
  }
  const item =  (raw as Record<string, any>)
  const actions = Array.isArray(item.actions) ? item.actions : []
  return {
    task: normalizeTask(item.task),
    target: normalizeObjectRef(item.target),
    actions: actions
      .filter((action) => action !== null && typeof action === 'object' && typeof action.action === 'string')
      .map((action) => ({
        action: action.action,
        label: typeof action.label === 'string' ? action.label : undefined,
        requiresConfirmation: action.requiresConfirmation === true,
      })),
    blockedReason: typeof item.blockedReason === 'string' && item.blockedReason !== '' ? item.blockedReason : null,
    facts: item.facts !== null && typeof item.facts === 'object' && !Array.isArray(item.facts) ? item.facts : {},
    asOf: typeof item.asOf === 'string' ? item.asOf : new Date().toISOString(),
  }
}

function publicBindingOf(binding: BindingRecord) {
  return {
    taskId: binding.taskId,
    label: binding.label,
    fingerprint: binding.fingerprint,
    defaultSessionId: binding.defaultSessionId,
    sessions: binding.sessions,
    createdAt: binding.createdAt,
    updatedAt: binding.updatedAt,
  }
}

/**
 * 通用任务上下文段：身份来自持久绑定，事实来自上次读取的快照（带读取时点）。
 */
function renderContext(binding: BindingRecord, snapshot: TaskDetail|null): string {
  const lines = [
    '### 当前任务（界面绑定，不是从对话里猜的）',
    `用户在界面上选中的就是这条任务；他说「这条」「当前这条任务」时指的都是它。`,
    `- 任务 ${binding.taskId} · ${snapshot?.task.title ?? binding.label}（${snapshot?.task.type ?? '类型未知'}）`,
  ]
  if (snapshot === null) {
    lines.push('- 事实还没读：这条会话尚未选择任务（或刚重启）。要回答事实问题先读任务详情，不要凭记忆下结论。')
    return lines.join('\n')
  }
  if (snapshot.target !== null) lines.push(`- 办理对象：${snapshot.target.type} ${snapshot.target.id}`)
  const facts = Object.entries(snapshot.facts)
    .filter(([, value]) => typeof value === 'string' || typeof value === 'number')
    .map(([key, value]) => `${key}=${String(value)}`)
  lines.push(`- 事实（读取于 ${snapshot.asOf}）：${facts.length > 0 ? facts.join('；') : '该对象没有可展示的标量事实'}`)
  lines.push(`- 读取时可办动作：${snapshot.actions.length > 0 ? snapshot.actions.map((item) => item.action).join(' / ') : '无（见 blockedReason）'}`)
  if (snapshot.blockedReason !== null) lines.push(`- 阻断原因：${snapshot.blockedReason}`)
  lines.push('- 这是**上次读取**的快照，可能已经变化：落锤前重新读取，不要把这些值当提交依据。')
  return lines.join('\n')
}

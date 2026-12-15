/** 运行时只依赖能力契约和宿主端口。 */
import { AgenticError, CODES, EVENTS, NAVIGATION_STATUS, correlationId } from './protocol.ts'
import { validateUIHostPort, type UIHostPort, type PromptContext, type PromptSection, type SessionRef, type ToolCall } from './ports.ts'
import type { Fields, Application, Surface } from './application.ts'
import { collectApplications, describeTool } from './runtime/catalog.ts'
import { createWorkspace, type ToolResult } from './runtime/workspace.ts'
import { createSessions } from './runtime/sessions.ts'
import type { Submit, Snapshot } from './runtime/forms.ts'
import { requireText, toAgenticError } from './http.ts'
import { createTransport } from './runtime/transport.ts'
import { createSelection } from './runtime/selection.ts'
import { createFormCollaboration, type FormCollaboration, type FormHttpBody } from './runtime/form-collab.ts'
import { FORM_TOOLS, type FormChanges, type ProposalResult } from './form/types.ts'

const NAVIGATION_TTL_MS = 5 * 60_000
const MAX_NAVIGATIONS = 1024

export type { ScopedSessionSpec, SessionProfile, SessionRef, Scope, ToolCall } from './ports.ts'
export type { Session } from './runtime/sessions.ts'
export type { WorkspaceState, ToolResult } from './runtime/workspace.ts'
export type { Submit, SubmissionResult } from './runtime/forms.ts'
export type Runtime = ReturnType<typeof createRuntime>
export type AgentPort = ReturnType<Runtime['agentFor']>
export type WorkspacePort = ReturnType<Runtime['workspaceFor']>

export interface RuntimeOptions {
  host: UIHostPort
  namespace: string
  identity(): Promise<{ accountId: string, displayName?: string }>
  applications?: readonly Application[]
  prefix?: string
  workspace?: string
  now?: () => number
  /** 跨端读取/校验/写入的等待上限，默认 10 秒。 */
  formTimeoutMs?: number
  onEvent?: (event: Fields) => void
}

export function createRuntime(options: RuntimeOptions) {
  const host = validateUIHostPort(options.host)
  const namespace = requireText(options.namespace, 'namespace')
  const workspace = options.workspace ?? ''
  const prefix = (options.prefix ?? '/agentic').replace(/\/+$/, '')
  const now = options.now ?? Date.now
  const applications = [...(options.applications ?? [])]
  let catalog = collectApplications(applications)
  let surfaces = [...catalog.surfaces.values()]
  const lookup = (id: string) => {
    const tool = catalog.tools.get(id)
    if (!tool) throw new AgenticError(404, CODES.unknownTool, '未知工具 ' + id)
    return tool
  }
  function install(application: Application) {
    if (mounted) throw new Error('请在挂载前安装应用')
    catalog = collectApplications([...applications, application])
    applications.push(application)
    surfaces = [...catalog.surfaces.values()]
  }

  type Navigation = { surface: string, target: { kind: 'page', view: string, params: Fields } }
  const navigationCommands = new Map<string, Navigation & {
    sessionId: string, toolId: string, status: string, expiresAt: number
  }>()
  function pruneNavigations() {
    const time = now()
    for (const [key, command] of navigationCommands) {
      if (command.expiresAt <= time) navigationCommands.delete(key)
    }
  }

  const selection = createSelection({ surfaces: () => surfaces, visibleSurfaces, now,
    enrolled: id => !!host.session.policyFor(id), publish: event => publish(event) })
  const { selectionOf, setSelection, selectionSectionOf, consumeSelectionSection } = selection
  let formCollab: FormCollaboration | undefined
  const transport = createTransport({ host, namespace, prefix, workspace, identityOf, now,
    surfaceCount: () => surfaces.length, visibleSurfaces, workspaceFor, ackNavigation, selectionOf,
    onEvent: options.onEvent,
    forms: () => dispatchForm,
    formDisconnected: (sessionId, connectionId) => formCollab?.onDisconnected(sessionId, connectionId),
  })
  const { routes, publish, handler } = transport

  const sessions = createSessions({ host, namespace, workspace, identity: identityOf, lookup,
    applicationSkills: () => catalog.skillsByTool,
    collaborativeFormTools: () => new Set([...catalog.tools.values()]
      .filter(tool => tool.surface?.kind === 'form' && tool.surface.readable !== undefined)
      .map(tool => tool.id)),
    makeWorkspace: (id, actor) => createWorkspace(actor, now,
      event => publish({ ...event, sessionId: id }),
      (view: Navigation, toolId) => {
        pruneNavigations()
        if (navigationCommands.size >= MAX_NAVIGATIONS) navigationCommands.delete(navigationCommands.keys().next().value!)
        const commandId = correlationId('nav')
        navigationCommands.set(commandId, { ...view, sessionId: id, toolId,
          status: 'dispatched', expiresAt: now() + NAVIGATION_TTL_MS })
        publish({ ...view, commandId, kind: EVENTS.navigate, sessionId: id })
        return commandId
      },
      lookup),
  })
  const { allowed, withSession, openScoped, openFree } = sessions
  formCollab = createFormCollaboration({
    now, ...(options.formTimeoutMs !== undefined ? { timeoutMs: options.formTimeoutMs } : {}), withSession,
    workspaceOf: sessionId => sessions.get(sessionId)?.workspace,
    publishTo: transport.publishTo,
    hasConnection: transport.hasConnection,
  })
  function requireSession(sessionId: unknown): string {
    const id = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (id === '') throw new AgenticError(400, CODES.noSession, '这个动作必须来自一条会话')
    return id
  }

  function forbidden(): never {
    throw new AgenticError(403, CODES.sessionForbidden, '未授权访问该会话或使用该能力')
  }

  function visibleSurfaces(id: string) {
    const visible = new Set([...catalog.tools.values()].filter(t => allowed(id, t.id)).map(t => t.surface))
    return surfaces.filter(s => visible.has(s))
  }

  async function identityOf(): Promise<{ accountId: string, displayName?: string }> {
    const identity = await options.identity()
    if (identity === null || typeof identity !== 'object' || typeof identity.accountId !== 'string' || identity.accountId === '') {
      throw new AgenticError(500, CODES.domainError, '领域没有给出可信身份')
    }
    return identity
  }

  /**
   * UI 回报导航的实际结局。commandId 用于去重：同一条指令只应用一次。
   */
  function ackNavigation(body: { commandId?: unknown, sessionId?: unknown, status?: unknown }) {
    const id = requireText(body.sessionId, 'sessionId')
    const commandId = typeof body.commandId === 'string' ? body.commandId.trim() : ''
    if (commandId === '') throw new AgenticError(400, CODES.badCommandId, '缺少导航 commandId')
    const status = typeof body.status === 'string' ? body.status.trim() : ''
    if (!NAVIGATION_STATUS.includes( (status as any))) {
      throw new AgenticError(400, CODES.badRequest, `导航回执状态不合法：${status || '(空)'}`)
    }
    pruneNavigations()
    const command = navigationCommands.get(commandId)
    if (!command || command.sessionId !== id) {
      throw new AgenticError(400, CODES.badCommandId, '该会话没有这条导航命令，或命令已过期')
    }
    if (!allowed(id, command.toolId)) forbidden()
    if (command.status !== 'dispatched' && command.status !== status) {
      throw new AgenticError(409, CODES.navigationConflict, '导航已有不同的回执')
    }
    command.status = status
    return { commandId, status, surface: command.surface, target: structuredClone(command.target) }
  }

  function contextRefText(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
  }

  async function dispatchForm(operation: string, rawBody: Fields, _req: unknown): Promise<unknown> {
    if (!formCollab) throw new AgenticError(503, CODES.formUnavailable, '表单协作尚未就绪')
    const body = { ...rawBody, sessionId: requireText(rawBody.sessionId, 'sessionId') } as FormHttpBody
    switch (operation) {
      case 'bind':
        return formCollab.bind(body.sessionId, body)
      case 'unbind':
        return formCollab.unbind(body.sessionId, body)
      case 'capture': {
        return formCollab.capture(body.sessionId, body)
      }
      case 'reference':
        return formCollab.capture(body.sessionId, { ...body, mode: 'reference' })
      case 'response':
        return formCollab.handleResponse(body)
      case 'apply':
        return formCollab.apply(body.sessionId, body)
      case 'dismiss':
        return formCollab.dismiss(body.sessionId, body)
      default:
        throw new AgenticError(404, CODES.unknownRoute, '未知表单操作 ' + operation)
    }
  }

  async function captureFormForMessage(
    sessionId: string, messageId: string, options: { mode?: 'send' | 'reference' } = {},
  ) {
    const id = requireSession(sessionId)
    const ref = requireText(messageId, 'messageId')
    const result = await formCollab!.capture(id, {
      sessionId: id,
      contextRef: options.mode === 'reference' ? undefined : ref,
      mode: options.mode ?? 'send',
    })
    return result
  }

  function consumeFormReference(sessionId: string, messageId: string): Promise<boolean> {
    const id = requireSession(sessionId)
    const ref = requireText(messageId, 'messageId')
    return formCollab!.consumeExplicitReference(id, ref)
  }

  function formContextOf(sessionId: string, context?: { contextRef?: string, messageId?: string }): string | undefined {
    void sessionId
    return contextRefText(context?.contextRef) ?? contextRefText(context?.messageId)
  }

  function formPromptFor(sessionId: string, context?: { contextRef?: string, messageId?: string }): string {
    const id = requireSession(sessionId)
    return formCollab?.promptSection(id, formContextOf(id, context)) ?? ''
  }

  async function preparePrompt(input: {
    sessionId: string, contextRef?: string, messageId?: string,
  }): Promise<string> {
    const sessionId = requireSession(input.sessionId)
    const context: PromptContext = {
      sessionId,
      ...(contextRefText(input.contextRef) ? { contextRef: contextRefText(input.contextRef) } : {}),
      ...(contextRefText(input.messageId) ? { messageId: contextRefText(input.messageId) } : {}),
    }
    const sections = promptSections().sort((left, right) => left.order - right.order)
    for (const section of sections) await section.prepare?.(context)
    return sections.map(section => section.text(context)).filter(Boolean).join('\n\n')
  }

  function toolSpecs(sessionId?: string) {
    const specs = [...catalog.tools.values()].filter(t => sessionId === undefined || allowed(sessionId, t.id))
      .map(describeTool)
    const editing = [...catalog.tools.values()]
      .some(tool => tool.surface?.kind === 'form' && tool.surface.readable !== undefined)
    if (editing) {
      const formSpecs = formToolSpecs()
      specs.push(...(sessionId === undefined
        ? formSpecs
        : formSpecs.filter(spec => allowed(sessionId, spec.name))))
    }
    return specs.sort((a,b) => Number(!!a.surfaceId) - Number(!!b.surfaceId))
  }

  function formToolSpecs() {
    return [
      {
        name: FORM_TOOLS.getValues,
        kind: 'surface' as const,
        description: '读取当前已绑定表单的最新授权值。表单未绑定时失败；不会用旧快照或空对象替代。',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false,
        },
      },
      {
        name: FORM_TOOLS.propose,
        kind: 'surface' as const,
        description: '对当前已绑定表单提出增量修改建议。changes 可以是字段对象或 JSON Patch 数组；只展示待用户确认的建议，不会直接写入或提交业务动作。',
        parameters: {
          type: 'object',
          properties: {
            changes: {
              anyOf: [
                { type: 'object', additionalProperties: true },
                { type: 'array', items: { type: 'object', additionalProperties: true } },
              ],
              description: '要建议修改的字段对象，或 add / replace / remove 的 JSON Patch 数组。',
            },
          },
          required: ['changes'],
          additionalProperties: false,
        },
      },
    ]
  }

  function answerPrompt(sessionId: string | null, name: string, mode: 'chat' | 'demo') {
    if (!sessionId || !host.session.policyFor(sessionId)?.interactiveAnswers || !allowed(sessionId, name)) return ''
    const tool = catalog.tools.get(name)
    return tool?.answer?.prompt(describeTool(tool).parameters, mode) ?? ''
  }

  function promptSections(): PromptSection[] {
    return [
      { name: namespace + ':surfaces', order: 9000, text: ({ sessionId }) => {
        if (!sessionId) return ''
        const tools = toolSpecs(sessionId).filter(t => t.surfaceId)
        if (!tools.length) return ''
        return ['可用界面工具（已派发不代表用户已看到）',
          ...tools.map(t => t.name + ' ' + t.title + ' ' + t.description)].join('\n')
      } },
      ...[...catalog.tools.values()].filter(tool => tool.answer).map(({ id }): PromptSection => ({
        name: namespace + ':answer-' + id, order: 9050,
        text: ({ sessionId }) => answerPrompt(sessionId, id, 'chat'),
      })),
      { name: namespace + ':context', order: 9100,
        prepare: async (context) => {
          if (!context.sessionId) return
          const ref = contextRefText(context.contextRef) ?? contextRefText(context.messageId)
          if (ref) await formCollab?.consumeExplicitReference(context.sessionId, ref)
        },
        text: (context) => {
          if (!context.sessionId) return ''
          const ref = formContextOf(context.sessionId, {
            ...(context.contextRef ? { contextRef: context.contextRef } : {}),
            ...(context.messageId ? { messageId: context.messageId } : {}),
          })
          return [sessions.prompt(context.sessionId), formCollab?.promptSection(context.sessionId, ref) ?? '']
            .filter(Boolean).join('\n')
        } },
      { name: namespace + ':selection-context', order: 9200, text: ({ sessionId }) => consumeSelectionSection(sessionId) },
    ]
  }

  type AgentRef = SessionRef & { contextRef?: string, messageId?: string }
  interface AgentFormPropose {
    (generation: number, draftVersion: number, patch: Fields): Promise<string>
    (changes: FormChanges, options?: { contextRef?: string }): Promise<ProposalResult>
  }

  function agentFor(ref: AgentRef) {
    const { sessionId } = ref
    const id = requireSession(sessionId)
    function resolveContext(input?: { contextRef?: string }): string | undefined {
      return contextRefText(input?.contextRef) ?? contextRefText(ref.contextRef) ??
        contextRefText(ref.messageId)
    }
    async function proposeForm(
      generationOrChanges: number | FormChanges,
      draftVersionOrOptions?: number | { contextRef?: string },
      patch?: Fields,
      options?: { contextRef?: string },
    ): Promise<string | ProposalResult> {
      if (typeof generationOrChanges === 'number') {
        const draftVersion = typeof draftVersionOrOptions === 'number' ? draftVersionOrOptions : 0
        return withSession(id, (ws, access) =>
          ws.propose({ generation: generationOrChanges, draftVersion }, patch ?? {}, access))
      }
      const input = (typeof draftVersionOrOptions === 'object' && draftVersionOrOptions !== null
        ? draftVersionOrOptions : options) ?? {}
      return formCollab!.propose(id, generationOrChanges, { contextRef: resolveContext(input) })
    }
    return {
      async invoke(call: ToolCall): Promise<ToolResult> {
        try {
          if (call.toolId === FORM_TOOLS.getValues || call.toolId === FORM_TOOLS.propose) {
            if (!allowed(id, call.toolId)) {
              return { state: 'rejected', code: CODES.sessionForbidden, reason: '当前会话未启用表单协作' }
            }
            const contextRef = contextRefText(ref.contextRef) ?? contextRefText(ref.messageId)
            if (!contextRef) {
              return {
                state: 'rejected',
                code: CODES.formUnavailable,
                reason: '当前表单工具调用缺少可靠的消息上下文',
              }
            }
            if (call.toolId === FORM_TOOLS.getValues) {
              const values = await formCollab!.getValues(id, { contextRef })
              return { state: 'answered', data: values }
            }
            const rawArgs = call.args ?? {}
            if (Object.hasOwn(rawArgs, 'draft')) {
              return {
                state: 'rejected',
                code: CODES.formRejected,
                reason: 'form_propose 不再接受旧 draft 参数，请通过 changes 提交修改',
              }
            }
            const extra = Object.keys(rawArgs).filter(key => key !== 'changes')
            if (extra.length) {
              return {
                state: 'rejected',
                code: CODES.formRejected,
                reason: 'form_propose 只接受 changes 参数',
              }
            }
            const changes = rawArgs.changes as FormChanges | undefined
            if (changes === undefined) {
              return { state: 'rejected', code: CODES.formRejected, reason: 'form_propose 需要 changes 参数' }
            }
            const result = await formCollab!.propose(id, changes, { contextRef, requireSnapshot: true })
            if (result.state === 'proposed' && result.proposalId) {
              const surface = sessions.get(id)?.workspace.activeFormBinding?.descriptor.id ?? 'form'
              return {
                state: 'proposed',
                surface,
                data: { proposalId: result.proposalId },
                proposalId: result.proposalId,
              }
            }
            return {
              state: 'rejected',
              code: result.state === 'stale' ? CODES.staleWorkspace : CODES.formRejected,
              reason: result.reason ?? '无法提出建议',
            }
          }
          // 入队前记录工作区版本，排队期间的人工编辑优先。
          const stamp = sessions.get(id)?.workspace.stamp ?? { generation: 0, draftVersion: 0 }
          const { toolId, args, callId } = structuredClone(call)
          return await withSession(id, (ws, access) =>
            ws.invoke(lookup(toolId), args, access, undefined, stamp, callId))
        } catch (error) {
          const e = toAgenticError(error, CODES.domainError, '工具执行失败')
          return { state: 'rejected', code: e.code, reason: e.message }
        }
      },
      getValues(input: { contextRef?: string } = {}) {
        return formCollab!.getValues(id, { contextRef: resolveContext(input) })
      },
      propose: proposeForm as AgentFormPropose,
    }
  }

  function workspaceFor({ sessionId }: SessionRef, req?: unknown) {
    const id = requireSession(sessionId)
    return {
      current: () => withSession(id, (ws, access) => ws.current(access), req),
      select: (surface: string, items: unknown[]) => withSession(id, async () => setSelection(id, { surface, items }), req),
      edit: (stamp: Snapshot, fields: Fields) => withSession(id, (ws, access) => ws.update(stamp, fields, access), req),
      settle: (proposalId: string, outcome: string) => withSession(id, (ws, access) => ws.settle(proposalId, outcome, access), req),
      submit: (request: Submit) => withSession(id, (ws, access) => ws.submit(structuredClone(request), access), req),
      confirm: async (confirmationId: string) => {
        const plan = await withSession(id, (ws, access) => ws.confirmationPlan(confirmationId, access), req)
        if (!plan.bound) return withSession(id, (ws, access) => ws.confirm(confirmationId, access), req)
        const raw = await formCollab!.readRawValues(id, {
          bindingId: plan.bindingId, connectionId: plan.connectionId,
        })
        const fields = Object.fromEntries(plan.writable
          .filter(key => Object.prototype.hasOwnProperty.call(raw, key))
          .map(key => [key, raw[key]]))
        return withSession(id, (ws, access) =>
          ws.confirmWithFields(confirmationId, fields, correlationId('resubmit'), access), req)
      },
      back: () => withSession(id, (ws, access) => ws.back(access), req),
      discard: (stamp: Snapshot) => withSession(id, async ws => ws.discard(stamp), req),
      openUI: (tool: string, args: Fields, callId: string, toolArgs: Fields) =>
        withSession(id, (ws, access) => ws.openPresentation(tool, args, callId, toolArgs, access), req),
      queryUI: (callId: string, args: Fields) =>
        withSession(id, (ws, access) => ws.refetchPresentation(callId, args, access), req),
      openRow: (callId: string, link: string, rowId: unknown) =>
        withSession(id, (ws, access) => ws.navigatePresentation(callId, link, rowId, access), req),
    }
  }

  /** 宿主工具只收到显式的模型投影。渲染数据单独通过会话事件送到工作区。 */
  async function executeTool(name: string, args: Fields, exec: unknown) {
    const sessionId = host.session.currentOf(exec)
    if (!sessionId) return { status: 'unavailable', message: '缺少会话身份' }
    const callId = typeof (exec as any)?.callId === 'string' ? String((exec as any).callId) : undefined
    const contextRef = contextRefText((exec as any)?.contextRef) ?? contextRefText((exec as any)?.messageId) ??
      contextRefText((exec as any)?.message?.id)
    const result = await agentFor({ sessionId, ...(contextRef ? { contextRef } : {}) }).invoke({ toolId: name, args, callId })
    if (result.state === 'rejected') return { status: 'error', code: result.code, message: result.reason, data: null }
    const { state, data, ...meta } = result
    if ('presentation' in meta) {
      return { status: 'ok', data, presentation: meta.presentation }
    }
    return { status: 'ok', data: Object.keys(meta).length ? { ...data, ...meta, status: state } : data }
  }

  // ───────────────────────── 装配 ─────────────────────────

  let mounted = false
  function mount(): () => Promise<void> {
    if (mounted) throw new Error('该运行时已经挂载，不能重复注册工具和路由')
    mounted = true
    const specs = toolSpecs()
    for (const spec of specs) {
      host.tools.register({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        execute: (args, exec) => executeTool(spec.name, args, exec),
      })
    }
    const registeredNames = specs.map((spec) => spec.name)
    host.tools.restrict(registeredNames, (id) => registeredNames.filter((name) => allowed(id, name)))
    for (const section of promptSections()) host.prompt.register(section)
    const disposeRoute = host.http.route(prefix, handler)
    return async () => {
      disposeRoute()
      transport.close()
      formCollab?.close()
      navigationCommands.clear()
      selection.clear()

      await sessions.close()
    }
  }
  return {
    handler, mount, routes, namespace, install, get surfaces() { return surfaces },
    openFree, openScoped, agentFor, workspaceFor, toolSpecs, promptSections, answerPrompt, executeTool,
    captureFormForMessage, consumeFormReference, preparePrompt,
    formPromptFor,
    // 宿主主动切换已授权的工作区。模型和客户端没有指定任意目标会话的接口。
    async focusSession(from: SessionRef, to: SessionRef) {
      const { accountId } = await identityOf()
      for (const { sessionId } of [from, to]) {
        if (!host.session.policyFor(sessionId) || sessions.get(sessionId)?.actorId !== accountId) forbidden()
      }
      publish({ kind: EVENTS.focus, sessionId: from.sessionId, nextSessionId: to.sessionId })
    },
    ackNavigation, setSelection, selectionOf, selectionSectionOf,
  }
}

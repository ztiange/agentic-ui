/** 运行时只依赖能力契约和宿主端口。 */
import { AgenticError, CODES, EVENTS, NAVIGATION_STATUS, correlationId } from './protocol.ts'
import { validateUIHostPort, type UIHostPort, type PromptSection, type SessionRef, type ToolCall } from './ports.ts'
import type { Fields, Application, Surface } from './application.ts'
import { collectApplications, describeTool } from './runtime/catalog.ts'
import { createWorkspace, type ToolResult } from './runtime/workspace.ts'
import { createSessions } from './runtime/sessions.ts'
import type { Submit, Snapshot } from './runtime/forms.ts'
import { requireText, toAgenticError } from './http.ts'
import { createTransport } from './runtime/transport.ts'
import { createSelection } from './runtime/selection.ts'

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
  const transport = createTransport({ host, namespace, prefix, workspace, identityOf, now,
    surfaceCount: () => surfaces.length, visibleSurfaces, workspaceFor, ackNavigation, selectionOf,
    onEvent: options.onEvent })
  const { routes, publish, handler } = transport

  const sessions = createSessions({ host, namespace, workspace, identity: identityOf, lookup,
    applicationSkills: () => catalog.skillsByTool,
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

  function toolSpecs(sessionId?: string) {
    return [...catalog.tools.values()].filter(t => sessionId === undefined || allowed(sessionId, t.id))
      .map(describeTool).sort((a,b) => Number(!!a.surfaceId) - Number(!!b.surfaceId))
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
      { name: namespace + ':context', order: 9100, text: ({ sessionId }) => sessionId ? sessions.prompt(sessionId) : '' },
      { name: namespace + ':selection-context', order: 9200, text: ({ sessionId }) => consumeSelectionSection(sessionId) },
    ]
  }

  function agentFor({ sessionId }: SessionRef) {
    const id = requireSession(sessionId)
    return {
      async invoke(call: ToolCall): Promise<ToolResult> {
        try {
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
      propose: (generation: number, draftVersion: number, patch: Fields) =>
        withSession(id, (ws, access) => ws.propose({ generation, draftVersion }, patch, access)),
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
      confirm: (confirmationId: string) => withSession(id, (ws, access) => ws.confirm(confirmationId, access), req),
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
    const result = await agentFor({ sessionId }).invoke({ toolId: name, args, callId })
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
    const catalog = specs.map((spec) => spec.name)
    host.tools.restrict(catalog, (id) => catalog.filter((name) => allowed(id, name)))
    for (const section of promptSections()) host.prompt.register(section)
    const disposeRoute = host.http.route(prefix, handler)
    return async () => {
      disposeRoute()
      transport.close()
      navigationCommands.clear()
      selection.clear()

      await sessions.close()
    }
  }
  return {
    handler, mount, routes, namespace, install, get surfaces() { return surfaces },
    openFree, openScoped, agentFor, workspaceFor, toolSpecs, promptSections, answerPrompt, executeTool,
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

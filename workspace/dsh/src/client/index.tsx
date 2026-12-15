/**
 * workspace 的 client 半面：接管 DSH 主面板，**左边 workspace，右边原生会话**。
 *
 * 与 `workspace/ui/`（独立壳）的分工：
 * - 独立壳证明「会话能打开界面」；这里再往前走一步，把 workspace 与会话放进同一页。
 * - 两边读的是同一个 `/agentic` 通道；差别只在宿主给的布局能力。
 *
 * 页面不写在这个文件里：navigate 事件的 `view` 名交给 `views.tsx` 的注册表，
 * 面板只负责「握手 → 订阅 → 查表渲染 → 回执」。加一个页面时面板不改。
 *
 * 布局来自 `ctx.layout` 与 `main` 插槽：注册一个自有 main 面板并选中它，
 * 面板内部左栏自绘 workspace，右栏把 DSH 原生会话（SessionProvider + conversation.content）
 * 嵌进来 —— 与 rmb-edl 仓库 `app/agent/dsh` 的工作台同形，只是这里是示例。
 *
 * 宿主为图形和文字两种模式分别创建会话，浏览器不能指定外部会话。
 *
 * 本文件只依赖平台模块表里的 react；所有 `@deepseek-ai/*` 都是 `import type`，
 * 编译期擦除，运行时不需要它们出现在模块表里。
 */
import { Component, useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// `ctx.slots` 与 `ctx.uiRenderer` 的类型扩展在 renderer 的 client 入口里
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { PROTOCOL_VERSION as VERSION } from '../../../../src/protocol.ts'
import { workspaceConnection, type Navigation } from '../../../render/workspace.ts'
import { registerAnswerViews } from './answer-card'
import { messageOf, short } from './format'
import { answers } from '../../../build/registry.ts'
import { UnknownView, VIEW_STYLES, registerRenderers, supportsStandalone, useView } from './views'
import type { SelectionContext } from './views'
import { SelectionDock } from './selection-dock'
import { applySelectionEvent, resetSelectionMirror, restoreSelection, saveSelection, useSelectionMirror } from './selection-store'
import { useSessionReference, type SessionRef } from './session'
import { resolveWorkspaceLayout, type WorkspaceLayout, type WorkspaceSessionMode } from './layout'

export const name = 'agenticui-workspace'
export const inject = ['slots', 'layout', 'sessions']

/** 自有主面板的身份；`ctx.layout.selectPanel` 用它把中央区换成这个面板。 */
const PANEL_ID = 'agenticui-workspace' as MainPanelId
const API = '/agentic'
const CSS_TAG = 'dsh-agenticui-workspace'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * 面板内的会话座位。工作台面板是 root 作用域，只有声明了 session 作用域子槽，
     * 框架才会把 `SessionProvider` 注入到 props 里。
     */
    'agenticui.workspace.session': { kind: 'single'; scope: 'session' }
  }
}

/** 面板 props：三个会话相关的座位都由框架注入，不进模块表。 */
interface WorkspaceProps {
  SessionProvider?: (props: { session?: SessionRef; children: ReactNode }) => ReactNode
  renderFactorySlot?: (
    name: 'conversation.content',
    props: { variant: 'embedded'; phase: 'settling' | 'hero' | 'active'; hero: boolean },
  ) => ReactNode
  /** 声明了子槽就必须消费它：这里渲染会话座位（暂时没有任何 occupancy）。 */
  renderSlot?: (key: 'agenticui.workspace.session', owner: object) => ReactNode
}

interface Handshake {
  ok: boolean
  version: number | null
  namespace: string | null
  surfaces: number
}

/** apply 期间挂上的实例，供面板取用（单页单实例）。 */
let clientCtx: ClientContext | null = null

/** 壳的布局样式。页面自己的样式在 `views.tsx` 的 VIEW_STYLES 里，两边各管各的。 */
const SHELL_STYLES = `
.hw-frame { --hw-left-width: 360px; display: flex; height: 100%; min-height: 0; background: #f7f8f9; color: #1b232c; font: 13px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
.hw-left { width: var(--hw-left-width); flex: 0 0 auto; display: flex; flex-direction: column; gap: 12px; padding: 16px; overflow: auto; border-right: 1px solid #e3e7ec; background: #fbfcfd; }
.hw-brand { display: flex; flex-direction: column; gap: 2px; }
.hw-tabs {display:flex;gap:4px;background:#e9eef6;padding:4px;border-radius:10px}
.hw-tabs button {flex:1;cursor:pointer;border:0;border-radius:7px;background:transparent;color:#536580;font:inherit;padding:6px}
.hw-tabs button[aria-pressed=true] {background:white;color:#204fbc;box-shadow:0 1px 4px #162b5215}
.hw-brand strong { font-size: 14px; }
.hw-brand span { font-size: 11px; color: #6b7684; }
.hw-idle { display: flex; flex-direction: column; gap: 6px; padding: 18px 16px; border: 1px dashed #e3e7ec; border-radius: 10px; background: #fff; }
.hw-idle strong { font-size: 13px; font-weight: 500; color: #6b7684; }
.hw-idle span { font-size: 11px; color: #6b7684; }
.hw-hint { margin: 0; font-size: 11px; line-height: 1.7; color: #6b7684; }
.hw-log { margin: 0; padding: 0 0 0 16px; font-size: 11px; line-height: 1.8; color: #6b7684; }
.hw-error { margin: 0; font-size: 11px; color: #b3261e; }
.hw-right { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: #fff; }
.hw-right > * { min-height: 0; }
.hw-wait { margin: auto; font-size: 12px; color: #6b7684; }
.hw-dock { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 16px 8px; padding: 8px 10px; border: 1px solid #bfe3d2; border-radius: 10px; background: #f6fbf8; font-size: 11px; }
.hw-dock-note { margin-left: auto; color: #6b7684; }
.hw-answer-extension { padding: 4px 0; }
@media (max-width: 1180px) { .hw-left { width: 300px; } }
`

/**
 * 工作台面板：左 workspace、右原生会话。
 * @param props 框架注入的会话座位与工厂渲染能力
 */
function WorkspacePanel(props: WorkspaceProps): ReactNode {
  const [layout] = useState(() => resolveWorkspaceLayout(window.location.search))
  const [mode, setMode] = useState<WorkspaceSessionMode>(layout.defaultMode)
  // 同步卸载旧面板，包括原生会话 Provider、订阅和插件组件的局部状态。
  return <SessionPanel key={mode} {...props} layout={layout} mode={mode} setMode={setMode} />
}

function SessionPanel(props: WorkspaceProps & {
  layout: WorkspaceLayout
  mode: WorkspaceSessionMode
  setMode: (mode: WorkspaceSessionMode) => void
}): ReactNode {
  const { layout, mode } = props
  const [handshake, setHandshake] = useState<Handshake | null>(null)
  const [mainSession, setMainSession] = useState<WorkspaceSession | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const connection = useRef<ReturnType<typeof workspaceConnection> | null>(null)
  const [taskNav, setTasks] = useState<Navigation | null>(null)
  const [sessionNote, setSessionNote] = useState<string | null>(null)
  /** 最近一条 navigate 事件：页面由 `views.tsx` 按 view 名画，面板不认具体页面。 */
  const [navigation, setNavigate] = useState<any | null>(null)
  /**
   * 会话单份选中：与 Composer 引用条同读一份壳级镜像（selection-store）。
   * 从宿主读取当前会话快照，随下一条提示词消费。
   */
  const selection = useSelectionMirror()
  const [log, setLog] = useState<string[]>([])
  const navigate = navigation?.sessionId === sessionId ? navigation : null
  const formEventRef = useRef<{ sessionId: string, event: any } | null>(null)
  if (navigate === null || sessionId === null) {
    formEventRef.current = null
  } else if (!navigate.preview) {
    formEventRef.current = navigate.form?.editing?.supported && navigate.form.instanceId
      ? { sessionId, event: navigate }
      : null
  }
  const retainedForm = mode === 'visual' && sessionId !== null && formEventRef.current?.sessionId === sessionId
    ? formEventRef.current.event
    : null

  const addLog = useCallback((line: string) => {
    if (!layout.showDiagnostics) return
    setLog((previous) => [line, ...previous].slice(0, 6))
  }, [layout.showDiagnostics])
  const noteSession = useCallback((message: string) => setSessionNote(message), [])
  const reference = useSessionReference(clientCtx, sessionId, noteSession)

  // 1. 握手，向宿主申请当前模式对应的演示会话。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(`${API}/status`, { credentials: 'same-origin' })
        /** @type {any} */
        const status = await response.json().catch(() => null)
        if (cancelled) return
        const next: Handshake = {
          ok: status?.ok === true && status.protocolVersion === VERSION,
          version: typeof status?.protocolVersion === 'number' ? status.protocolVersion : null,
          namespace: typeof status?.namespace === 'string' ? status.namespace : null,
          surfaces: typeof status?.surfaceCount === 'number' ? status.surfaceCount : 0,
        }
        setHandshake(next)
        if (!next.ok) {
          setSessionNote('无法连接工作台，请检查服务并确认两端使用协议 v4')
          return
        }
        addLog(`握手成功：协议 v${next.version} · ${next.namespace} · ${next.surfaces} 个面`)
        const created = await createSession(mode)
        if (cancelled) return
        setMainSession(created)
        setSessionId(created.sessionId)
        addLog(`演示会话 ${short(created.sessionId)}`)
      } catch (error) {
        if (!cancelled) setSessionNote(`工作台连接失败：${messageOf(error)}`)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [addLog, mode])

  // 2. 会话切换时同时释放连接、旧导航和待发引用。
  useEffect(() => {
    if (sessionId === null) return
    let active = true
    setSessionNote(null)
    setTasks(null)
    setNavigate(null)
    const workspace = workspaceConnection(sessionId, {
      render: setNavigate, focus: setSessionId, tasks: setTasks, error: addLog,
    })
    connection.current = workspace
    const source = new EventSource(`${API}/events?protocol=${VERSION}&sessionId=${encodeURIComponent(sessionId)}&connectionId=${encodeURIComponent(workspace.connectionId)}`)
    source.onopen = () => {
      if (!active) return
      addLog('事件流已连（SSE）')
      workspace.connect(mainSession?.hasTasks === true)
      void restoreSelection(sessionId).catch(error => {
        if (active) addLog(messageOf(error))
      })
    }
    source.onmessage = (message: MessageEvent<string>) => {
      /** @type {any} */
      let event: any
      try {
        event = JSON.parse(message.data)
      } catch {
        return
      }
      if (!active || event?.sessionId !== sessionId) return
      if (event.kind === 'selection-changed') {
        // 选中是会话级状态：POST 与 SSE 都写同一份壳级镜像，左栏与 Composer 引用条随之更新
        applySelectionEvent(event)
        addLog(
          `selection-changed：${String(event.surface ?? '—')} · ${Array.isArray(event.items) ? event.items.length : 0} 项`,
        )
        return
      }
      workspace.receive(event)
      if (event?.kind !== 'navigate') return
      addLog(`收到导航 ${String(event.surface)}`)
    }
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) setSessionNote('会话不可用，请刷新工作台')
      else addLog('事件流断开，浏览器会自动重连')
    }
    return () => {
      active = false
      workspace.close()
      source.close()
      resetSelectionMirror()
    }
  }, [addLog, sessionId, mainSession])

  useEffect(() => {
    if (!clientCtx || mode !== 'visual' || !mainSession || mainSession.sessionId !== sessionId || !connection.current) return
    return registerAnswerViews(clientCtx, mainSession, connection.current.refresh, answers)
  }, [mainSession, sessionId, mode])

  const Provider = props.SessionProvider
  const renderFactory = props.renderFactorySlot
  const sessionReady = Provider !== undefined && renderFactory !== undefined && reference !== null
  /** 「界面选中」的壳侧上下文：面声明随 navigate 下发，已加入条目来自面板镜像。 */
  const contextFor = (event: any): SelectionContext | undefined =>
    event === null
      ? undefined
      : {
          surfaceSpec: event.surfaceSpec ?? null,
          selected:
            selection.sessionId === event.sessionId && selection.surface === event.surface
              ? selection.items
              : [],
          saveSelection: (items) =>
            saveSelection(String(event.sessionId ?? ''), String(event.surface ?? ''), items),
          formMount: connection.current?.formMountFor(event),
        }
  const viewContext = contextFor(navigate)
  const formContext = contextFor(retainedForm)
  const viewKey = navigate === null
    ? ''
    : navigate.form?.editing?.supported && navigate.form.instanceId
      ? [sessionId, 'form', navigate.surface, navigate.form.instanceId].join(':')
      : [sessionId, navigate.surface, navigate.preview ? 'preview' : navigate.commandId ? 'command:' + navigate.commandId : 'view'].join(':')
  const mainEvent = navigate !== null && !navigate.preview ? navigate : null
  const previewEvent = navigate?.preview ? navigate : null

  async function referenceCurrentForm() {
    try {
      const result = await connection.current?.referenceForm()
      if (result?.armed) setSessionNote('已引用当前表单，下一条消息进入模型步骤时会读取当时的表单快照。')
      else setSessionNote('当前没有可引用的已绑定表单。')
    } catch (error) {
      setSessionNote(`引用当前表单失败：${messageOf(error)}`)
    }
  }

  return (
    <div
      className="hw-frame"
      data-layout={layout.name}
      style={{ '--hw-left-width': `${layout.leftWidth}px` } as CSSProperties}
    >
      <section className="hw-left">
        <header className="hw-brand">
          <strong>Agentic Workspace</strong>
          {layout.showProtocolSummary && (
            <span>
              {handshake === null
                ? '握手…'
                : handshake.ok
                  ? `协议 v${handshake.version} · ${handshake.namespace} · 已安装 ${handshake.surfaces} 个面`
                  : '握手失败'}
            </span>
          )}
        </header>

        {layout.showModeSwitch && (
          <nav className="hw-tabs" aria-label="工作台会话">
            <button type="button" aria-pressed={mode === 'visual'} onClick={() => mode === 'visual'
              ? mainSession && setSessionId(mainSession.sessionId)
              : props.setMode('visual')}>A · 交互视图</button>
            <button type="button" aria-pressed={mode === 'text'} onClick={() => props.setMode('text')}>B · 仅文字</button>
          </nav>
        )}
        {layout.showTasks && mode === 'visual' && taskNav && <div style={{ display: 'grid', gap: 5 }}>
          <strong>待办 · {taskNav.tasks.length}</strong>
          {taskNav.tasks.map(task => <button key={task.id} onClick={() =>
            connection.current?.choose({ taskId: task.id })}>{task.title}</button>)}
          {taskNav.continuous ? <button onClick={() => connection.current?.choose({ stop: true })}>停止连续办理</button>
            : taskNav.tasks.length > 0 && <button onClick={() => connection.current?.choose({ next: true })}>依次办理</button>}
        </div>}
        {navigate?.preview && <button onClick={() => connection.current?.back()}>返回表单</button>}
        {mode === 'visual' && navigate?.form?.editing?.supported && navigate.form.editing.ready && (
          <button type="button" onClick={() => void referenceCurrentForm()}>引用当前表单</button>
        )}
        {mode === 'text' ? (
          <div className="hw-idle"><strong>文字会话</strong><span>此会话仅提供已启用的文字查询工具，结果显示在右侧对话中。</span></div>
        ) : navigate === null && retainedForm === null ? (
          <div className="hw-idle">
            <strong>等助手把界面转过来</strong>
            <span>在右侧会话提问，工具返回的视图会显示在这里。</span>
          </div>
        ) : (
          <>
            {retainedForm !== null && (
              <div style={{ display: previewEvent ? 'none' : 'contents' }}>
                <ViewBoundary
                  key={[sessionId, 'form', retainedForm.surface, retainedForm.form?.instanceId].join(':')}
                  event={retainedForm}
                >
                  <MountedView event={retainedForm} context={formContext} />
                </ViewBoundary>
              </div>
            )}
            {mainEvent !== null && retainedForm === null && (
              <ViewBoundary key={viewKey} event={mainEvent}>
                <MountedView event={mainEvent} context={viewContext} />
              </ViewBoundary>
            )}
            {previewEvent !== null && (
              <ViewBoundary key={viewKey} event={previewEvent}>
                <MountedView event={previewEvent} context={viewContext} />
              </ViewBoundary>
            )}
          </>
        )}

        {(layout.showSelectionHint || (layout.showStandaloneLink && sessionId && supportsStandalone(navigate))) && (
          <p className="hw-hint">
            {layout.showSelectionHint && mode === 'visual' && '点击「加入对话」，下一条消息会带上选中的内容。'}
            {layout.showStandaloneLink && sessionId && supportsStandalone(navigate) && (
              <a href={`/hello-ui?sessionId=${encodeURIComponent(sessionId)}`} target="_blank" rel="noreferrer">在独立页面查看当前会话</a>
            )}
          </p>
        )}

        {layout.showDiagnostics && (
          <ul className="hw-log">
            {log.map((line, index) => (
              <li key={`${index}`}>{line}</li>
            ))}
          </ul>
        )}

        {sessionNote === null ? null : <p className="hw-error">{sessionNote}</p>}
      </section>

      <section className="hw-right">
        {sessionReady ? (
          <Provider session={reference}>
            {props.renderSlot?.('agenticui.workspace.session', {})}
            {renderFactory('conversation.content', { variant: 'embedded', phase: 'active', hero: false })}
          </Provider>
        ) : (
          <p className="hw-wait">{sessionNote ?? '正在准备会话…'}</p>
        )}
      </section>
    </div>
  )
}

/** 新建会话的重试间隔（毫秒）：总等待约 4.6 秒，覆盖 host 服务激活窗口。 */
const CREATE_DELAYS = [0, 150, 300, 600, 1200, 2400]

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

interface WorkspaceSession { sessionId: string, tools: string[], hasTasks: boolean }

async function createSession(mode: 'visual' | 'text'): Promise<WorkspaceSession> {
  let lastError: unknown = null
  for (const delay of CREATE_DELAYS) {
    if (delay > 0) await sleep(delay)
    try {
      const response = await fetch('/agentic-workspace/session?mode=' + mode, { method: 'POST', credentials: 'same-origin' })
      const body = await response.json()
      if (!response.ok || !body.ok || !body.sessionId) throw new Error(body.message ?? '会话创建失败')
      return { sessionId: body.sessionId, tools: body.tools ?? [], hasTasks: body.hasTasks === true }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('session create failed')
}

// 渲染函数和子组件都在边界内，只有 React 完成挂载后才回报成功。
class ViewBoundary extends Component<{ event: any; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { void acknowledge(this.props.event, 'unavailable') }
  render() {
    return this.state.failed ? <UnknownView event={this.props.event} /> : this.props.children
  }
}

function MountedView({ event, context }: { event: any; context?: SelectionContext }): ReactNode {
  const matched = useView(event)
  const acknowledged = useRef<string | undefined>(undefined)
  useEffect(() => {
    // 业务组件晚到或被释放时可以重新渲染，同一条导航只能有一个回执。
    if (!event.commandId || acknowledged.current === event.commandId) return
    acknowledged.current = event.commandId
    void acknowledge(event, matched ? 'applied' : 'unavailable')
  }, [event, matched])
  return matched ? matched.render(event, context) : <UnknownView event={event} />
}

async function acknowledge(event: any, status: 'applied' | 'unavailable'): Promise<void> {
  const { sessionId, commandId } = event
  if (!sessionId || !commandId) return
  try {
    await fetch(`${API}/navigate/ack`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-agentic-protocol': String(VERSION) },
      body: JSON.stringify({ sessionId, commandId, status }),
    })
  } catch {
    // 回执失败不改变本地画面；框架侧下一次打开会生成新的 commandId
  }
}

/**
 * client 半面入口：注入样式、注册主面板并选中它。
 * @param ctx client context
 */
export function apply(ctx: ClientContext): void {
  clientCtx = ctx
  ctx.provide('agenticUI', { registerRenderers })

  ctx.effect(() => {
    if (document.querySelector(`style[data-plugin-css="${CSS_TAG}"]`)) return () => {}
    const tag = document.createElement('style')
    tag.dataset.plugin = 'dsh-agenticui-workspace'
    tag.dataset.pluginCss = CSS_TAG
    // 壳的布局与页面的视觉一起注入：加一个页面只要再提供 view + 它的样式
    tag.textContent = SHELL_STYLES + VIEW_STYLES
    document.head.appendChild(tag)
    return () => tag.remove()
  }, 'agenticui-workspace: styles')

  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: PANEL_ID,
        children: { 'agenticui.workspace.session': { kind: 'single', scope: 'session' } },
      },
      WorkspacePanel,
    ),
  )

  // Composer 上方的「已加入对话」引用条：人把界面条目加进对话后，在输入框旁就能看见与移除
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register(
      { name: 'conversation.input.dock', id: 'agenticui-selection', order: 10 },
      SelectionDock,
    ),
  )

  // 只有明确进入工作台的页面才接管主面板。
  ctx.effect(() => {
    const requested = new URLSearchParams(window.location.search).get('agentic') === '1'
    if (requested) ctx.layout.selectPanel(PANEL_ID)
    return () => {
      if (requested) ctx.layout.selectPanel(null)
      resetSelectionMirror()
      clientCtx = null
    }
  }, 'agenticui-workspace: select panel')
}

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
 * 演示会话：DSH 不向外暴露「当前选中会话」，所以这里自己确保一条——
 * `sessionStorage` 记住 id，刷新复用；打不开就新建一条，不让右栏空着。
 *
 * 本文件只依赖平台模块表里的 react；所有 `@deepseek-ai/*` 都是 `import type`，
 * 编译期擦除，运行时不需要它们出现在模块表里。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// `ctx.slots` 与 `ctx.uiRenderer` 的类型扩展在 renderer 的 client 入口里
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { messageOf, short } from './format'
import { UnknownView, VIEWS, VIEW_STYLES, viewOf } from './views'
import type { SelectionContext } from './views'
import { SelectionDock } from './selection-dock'
import { applySelectionEvent, resetSelectionMirror, saveSelection, useSelectionMirror } from './selection-store'
import { useSessionReference, type SessionRef } from './session'

export const name = 'agenticui-workspace'
export const inject = ['slots', 'layout', 'sessions']

/** 自有主面板的身份；`ctx.layout.selectPanel` 用它把中央区换成这个面板。 */
const PANEL_ID = 'agenticui-workspace' as MainPanelId
const API = '/agentic'
/** 演示会话 id 的暂存键：刷新复用，不让每次打开都新建一条。 */
const SESSION_KEY = 'agenticui-workspace.session'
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
  workspace: string | null
}

/** apply 期间挂上的实例，供面板取用（单页单实例）。 */
let clientCtx: ClientContext | null = null

/** 壳的布局样式。页面自己的样式在 `views.tsx` 的 VIEW_STYLES 里，两边各管各的。 */
const SHELL_STYLES = `
.hw-frame { display: flex; height: 100%; min-height: 0; background: #f7f8f9; color: #1b232c; font: 13px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
.hw-left { width: 360px; flex: 0 0 auto; display: flex; flex-direction: column; gap: 12px; padding: 16px; overflow: auto; border-right: 1px solid #e3e7ec; background: #fbfcfd; }
.hw-brand { display: flex; flex-direction: column; gap: 2px; }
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
@media (max-width: 1180px) { .hw-left { width: 300px; } }
`

/**
 * 工作台面板：左 workspace、右原生会话。
 * @param props 框架注入的会话座位与工厂渲染能力
 */
function WorkspacePanel(props: WorkspaceProps): ReactNode {
  const [handshake, setHandshake] = useState<Handshake | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [sessionNote, setSessionNote] = useState<string | null>(null)
  /** 最近一条 navigate 事件：页面由 `views.tsx` 按 view 名画，面板不认具体页面。 */
  const [navigate, setNavigate] = useState<any | null>(null)
  /**
   * 会话单份选中：与 Composer 引用条同读一份壳级镜像（selection-store）。
   * 刷新后镜像清空；宿主那一份随下一条 prompt 消费后广播空事件，两边同步消失。
   */
  const selection = useSelectionMirror()
  const [log, setLog] = useState<string[]>([])
  /** 演示会话失效只重试一次：避免「打不开 → 新建 → 又打不开」无限循环。 */
  const retried = useRef(false)

  const addLog = useCallback((line: string) => {
    setLog((previous) => [line, ...previous].slice(0, 6))
  }, [])
  const noteSession = useCallback((message: string) => setSessionNote(message), [])
  const reference = useSessionReference(clientCtx, sessionId, noteSession)

  // 1. 握手，并确保有一条可用的演示会话（刷新复用，失效重建）
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(`${API}/status`, { credentials: 'same-origin' })
        /** @type {any} */
        const status = await response.json().catch(() => null)
        if (cancelled) return
        const next: Handshake = {
          ok: status?.ok === true,
          version: typeof status?.protocolVersion === 'number' ? status.protocolVersion : null,
          namespace: typeof status?.namespace === 'string' ? status.namespace : null,
          surfaces: typeof status?.surfaceCount === 'number' ? status.surfaceCount : 0,
          workspace: typeof status?.workspace?.path === 'string' ? status.workspace.path : null,
        }
        setHandshake(next)
        if (!next.ok) {
          addLog('握手失败：/agentic 没挂上，或这一页没通过栅栏')
          return
        }
        addLog(`握手成功：协议 v${next.version} · ${next.namespace} · ${next.surfaces} 个面`)
        const stored = window.sessionStorage.getItem(SESSION_KEY)
        if (stored !== null) {
          setSessionId(stored)
          addLog(`复用演示会话 ${short(stored)}`)
          return
        }
        addLog('准备演示会话：等 host 的会话服务就绪')
        const created = await createSession(next.workspace)
        if (cancelled) return
        setSessionId(created)
        addLog(`新建演示会话 ${short(created)}`)
      } catch (error) {
        if (!cancelled) addLog(`握手中断：${messageOf(error)}`)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [addLog])

  // 2. 记下的会话打不开（例如 DSH 重启后 id 失效）：清掉暂存，重建一条
  useEffect(() => {
    if (sessionId === null || reference !== null || sessionNote === null || retried.current) return
    retried.current = true
    window.sessionStorage.removeItem(SESSION_KEY)
    void (async () => {
      try {
        const created = await createSession(handshake?.workspace ?? null)
        setSessionNote(null)
        setSessionId(created)
        addLog(`原会话打不开，已新建 ${short(created)}`)
      } catch (error) {
        setSessionNote(`新建会话失败：${messageOf(error)}`)
      }
    })()
  }, [sessionId, reference, sessionNote, handshake, addLog])

  // 3. 订阅事件流：navigate 到了就交给 view 注册表，然后回执
  useEffect(() => {
    const source = new EventSource(`${API}/events`)
    source.onopen = () => addLog('事件流已连（SSE）')
    source.onmessage = (message: MessageEvent<string>) => {
      /** @type {any} */
      let event: any
      try {
        event = JSON.parse(message.data)
      } catch {
        return
      }
      if (event?.kind === 'selection-changed') {
        // 选中是会话级状态：POST 与 SSE 都写同一份壳级镜像，左栏与 Composer 引用条随之更新
        applySelectionEvent(event)
        addLog(
          `selection-changed：${String(event.surface ?? '—')} · ${Array.isArray(event.items) ? event.items.length : 0} 项`,
        )
        return
      }
      if (event?.kind !== 'navigate') return
      setNavigate(event)
      const view = typeof event.target?.view === 'string' ? event.target.view : null
      addLog(
        `navigate ${String(event.surface ?? '—')} ← ${short(String(event.sessionId ?? ''))} → ${
          view === null ? '（没有声明 view）' : viewOf(event) === null ? `${view}（没有实现）` : `已画出 ${view}`
        }`,
      )
      void acknowledge(String(event.commandId ?? ''))
    }
    source.onerror = () => addLog('事件流断开，浏览器会自动重连')
    return () => source.close()
  }, [addLog])

  const Provider = props.SessionProvider
  const renderFactory = props.renderFactorySlot
  const sessionReady = Provider !== undefined && renderFactory !== undefined && reference !== null
  const matched = navigate === null ? null : viewOf(navigate)
  /** 「界面选中」的壳侧上下文：面声明随 navigate 下发，已加入条目来自面板镜像。 */
  const viewContext: SelectionContext | undefined =
    navigate === null
      ? undefined
      : {
          surfaceSpec: navigate.surfaceSpec ?? null,
          selected:
            selection.sessionId === navigate.sessionId && selection.surface === navigate.surface
              ? selection.items
              : [],
          saveSelection: (items) =>
            saveSelection(String(navigate.sessionId ?? ''), String(navigate.surface ?? ''), items),
        }

  return (
    <div className="hw-frame">
      <section className="hw-left">
        <header className="hw-brand">
          <strong>Agentic Workspace</strong>
          <span>
            {handshake === null
              ? '握手…'
              : handshake.ok
                ? `协议 v${handshake.version} · ${handshake.namespace} · ${handshake.surfaces} 个面`
                : '握手失败'}
          </span>
        </header>

        {navigate === null ? (
          <div className="hw-idle">
            <strong>等助手把界面转过来</strong>
            <span>在右侧会话里说一句「跟张三打个招呼」或「看下最新的上证指数」</span>
          </div>
        ) : matched === null ? (
          <UnknownView event={navigate} />
        ) : (
          matched.render(navigate, viewContext)
        )}

        <p className="hw-hint">
          左边是 workspace，右边是 DSH 原生会话。页面来自插件：模型把姓名或标的放进工具参数，
          host 按登记校验后随 navigate 事件送到这里，`views.tsx` 按 view 名查表渲染；
          行情由插件去真实接口取，取不到就整次失败，不显示假数字。
        </p>

        <ul className="hw-log">
          {log.map((line, index) => (
            <li key={`${index}`}>{line}</li>
          ))}
        </ul>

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

/**
 * 确保存在一条演示会话：优先复用 sessionStorage 里的 id，没有就新建。
 *
 * host 刚启动时 `session/create` 可能还报 `service-unavailable`
 * （typert gateway 里 sessionController 尚未激活），所以这里按退避重试：
 * 首屏宁可多等一会儿，也不要直接空着右栏。
 *
 * @param workspace 会话工作目录（取自带话里的 workspace.path）；null 表示交给 host 默认
 * @returns 会话 id
 */
async function createSession(workspace: string | null): Promise<string> {
  const client = clientCtx
  if (client === null) throw new Error('client context 还没就位')
  let lastError: unknown = null
  for (const delay of CREATE_DELAYS) {
    if (delay > 0) await sleep(delay)
    try {
      const created =
        workspace === null ? await client.sessions.create() : await client.sessions.create({ cwd: workspace })
      window.sessionStorage.setItem(SESSION_KEY, created)
      return created
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('session create failed')
}

/** 回执：告诉框架「这个面真的到了人眼前」。失败不影响画面，下一次打开是新指令。 */
async function acknowledge(commandId: string): Promise<void> {
  if (commandId === '') return
  try {
    await fetch(`${API}/navigate/ack`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commandId, status: 'applied' }),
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

  // 打开页面就进这个面板：左侧 workspace 与右侧会话同屏，不先显示 DSH 默认会话页
  ctx.effect(() => {
    ctx.layout.selectPanel(PANEL_ID)
    return () => {
      ctx.layout.selectPanel(null)
      resetSelectionMirror()
      clientCtx = null
    }
  }, 'agenticui-workspace: select panel')
}

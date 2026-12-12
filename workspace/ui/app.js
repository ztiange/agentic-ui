// @ts-check
/**
 * 壳：握手 →（自建壳才建会话）→ 订阅事件 → 按 view 渲染 → 回执。
 *
 * 它不认识任何具体页面：页面从 `VIEWS` 来，渲染交给 view 注册表。
 * 加一个页面时，这个文件一行都不用改 —— 这是这次重构要守住的那条线。
 *
 * 两种用法共用这一份脚本，由 `<body data-mode>` 区分：
 * - `dev`：没有模型，按钮代替「用户说了一句话、模型从中取出工具入参」；
 * - `live`：真会话（DSH），会话由人在对话里开，工具由模型自己决定调。
 */
import { createViewRegistry, el, VIEW_STYLES } from '../render/views.mjs'
import { DEMO_UTTERANCES, VIEWS } from '../views.mjs'

const API = '/agentic'
const DEV = '/dev'
/** `dev` 才有建会话与演示按钮；`live` 只订阅事件。 */
const MODE = document.body.dataset.mode === 'live' ? 'live' : 'dev'

const state = {
  sessionId: null,
  toolPrefix: 'greet',
  /**
   * 会话单份选中：框架端按会话保存、新选择整体覆盖旧选择，壳只在本地镜像一份。
   * `surface` 决定 chips 归属：换面后旧的选中不显示，但框架里仍算这个会话的上下文。
   * @type {{ sessionId: string|null, surface: string|null, items: { id: string, label: string }[] }}
   */
  selection: { sessionId: null, surface: null, items: [] },
}
const views = createViewRegistry(VIEWS)

const $ = (id) => document.getElementById(id)

/**
 * @param {string} url
 * @param {{ method?: string, body?: unknown }} [init]
 */
async function request(url, init = {}) {
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

const api = (path, init) => request(API + path, init)

/** 页面样式与壳样式分开放：view 的样式随注册表一起走，两个壳长得一样。 */
function injectViewStyles() {
  if (document.querySelector('style[data-agentic-views]') !== null) return
  const tag = document.createElement('style')
  tag.dataset.agenticViews = 'shared'
  tag.textContent = VIEW_STYLES
  document.head.append(tag)
}

/** @param {string} line */
function log(line) {
  const item = el('li', '', line)
  $('log').prepend(item)
  while ($('log').children.length > 6) $('log').lastElementChild?.remove()
}

// 工具名由登记派生：<前缀>_ui_<面 id 把 . - 换成 _>。面 id 从 /surfaces 读，壳不自己拼。
/** @param {string} surfaceId */
function toolNameOf(surfaceId) {
  return `${state.toolPrefix}_ui_${String(surfaceId ?? '').replace(/[.-]/g, '_')}`
}

async function boot() {
  injectViewStyles()
  const { body: status } = await api('/status')
  if (status?.ok !== true) {
    $('status').textContent = '握手失败：/agentic 没挂上，或这一页没通过栅栏'
    return
  }
  state.toolPrefix = typeof status.toolPrefix === 'string' ? status.toolPrefix : 'greet'
  $('status').textContent =
    MODE === 'dev'
      ? `协议 v${status.protocolVersion} · ${status.identity?.displayName ?? status.identity?.accountId ?? '未署名'}`
      : `协议 v${status.protocolVersion} · ${status.namespace} · ${status.surfaceCount} 个面`

  // 自建壳没有模型：先建一条会话，再用按钮替模型按下工具
  if (MODE === 'dev') await bootSession()
  connectEvents()
}

async function bootSession() {
  const { body: surfaces } = await api('/surfaces')
  const registered = (surfaces?.surfaces ?? []).map((item) => item.id)
  $('tool-name').textContent = registered.map(toolNameOf).join(' / ')

  // 会话必须有任务身份：框架的绑定键是 命名空间 + 账号 + 任务。这里只有那一条假任务。
  const { body: tasks } = await api('/tasks')
  const task = tasks?.items?.[0]
  if (task === undefined) {
    $('status').textContent = '没有任务可挂'
    return
  }
  const { body: selected } = await api('/select', { method: 'POST', body: { taskId: task.id } })
  state.sessionId = selected?.sessionId ?? null
  log(`会话 ${state.sessionId} 已建立在任务 ${task.id}`)
  renderButtons(DEMO_UTTERANCES.filter((item) => registered.includes(item.surfaceId)))
}

/** @param {{ surfaceId: string, say: string, args: Record<string, unknown> }[]} items */
function renderButtons(items) {
  const row = $('says')
  row.replaceChildren()
  for (const item of items) {
    const button = el('button', '', `对助手说：${item.say}`)
    button.disabled = state.sessionId === null
    button.addEventListener('click', () => void say(item, /** @type {HTMLButtonElement} */ (button)))
    row.append(button)
  }
}

function connectEvents() {
  const source = new EventSource(API + '/events')
  source.onopen = () => log('事件流已连（SSE）')
  source.onmessage = (message) => {
    /** @type {any} */
    let event
    try {
      event = JSON.parse(message.data)
    } catch {
      return
    }
    if (event?.kind === 'selection-changed') {
      // 选中是会话级状态，别处改了就跟着记；不重画当前卡片，避免冲掉还没提交的勾选
      if (state.selection.sessionId !== null && event.sessionId === state.selection.sessionId) {
        state.selection = {
          sessionId: event.sessionId,
          surface: typeof event.surface === 'string' ? event.surface : null,
          items: Array.isArray(event.items) ? event.items : [],
        }
      }
      log(`selection-changed：${event.surface ?? '—'} · ${Array.isArray(event.items) ? event.items.length : 0} 项`)
      return
    }
    if (event?.kind !== 'navigate') return
    // 壳的全部「界面能力」就在这一句：按 view 查表渲染，未知 view 由注册表画兜底卡片。
    // ctx 是「壳 → view」的界面选中接口：面声明（selection 规格）、已加入的条目、提交函数。
    const ctx = {
      surfaceSpec: event.surfaceSpec ?? null,
      selected:
        state.selection.sessionId === event.sessionId && state.selection.surface === event.surface
          ? state.selection.items
          : [],
      saveSelection: selectionSaverFor(String(event.sessionId ?? ''), String(event.surface ?? '')),
    }
    const view = views.render($('stage'), event, ctx)
    log(`navigate ${event.surface} → ${view === null ? '没有对应的 view' : `已画出 ${view}`}`)
    void acknowledge(String(event.commandId ?? ''))
  }
  source.onerror = () => log('事件流断开，浏览器会自动重连')
}

/**
 * view 的「添加到对话」落到框架：POST 一次整体提交（空数组 = 清空）。
 * 成功后更新本地镜像并返回；失败把错误抛回 view，由视图就地提示。
 * @param {string} sessionId
 * @param {string} surfaceId
 * @returns {(items: { id: string, label: string }[]) => Promise<void>}
 */
function selectionSaverFor(sessionId, surfaceId) {
  return async (items) => {
    if (sessionId === '') throw new Error('事件里没有会话，无法提交选中')
    const { status, body } = await api('/selection', {
      method: 'POST',
      body: { sessionId, surface: surfaceId, items },
    })
    if (status !== 200 || body?.ok !== true) {
      throw new Error(typeof body?.message === 'string' ? body.message : `POST /agentic/selection 返回 ${status}`)
    }
    state.selection = { sessionId, surface: body.surface ?? null, items: Array.isArray(body.items) ? body.items : [] }
    log(
      state.selection.items.length === 0
        ? '已清空选中'
        : `已加入对话：${state.selection.items.map((item) => item.label).join('、')}（随下一条消息带入）`,
    )
  }
}

/** 回执：告诉框架「这个面真的到了人眼前」。没回执的导航不算完成。 */
/** @param {string} commandId */
async function acknowledge(commandId) {
  if (commandId === '') return
  try {
    await api('/navigate/ack', { method: 'POST', body: { commandId, status: 'applied' } })
  } catch {
    // 回执失败不改变本地画面；框架侧下一次打开会生成新的 commandId
  }
}

/**
 * 自建壳的按钮：真实宿主里这一跳是模型自己决定调这个工具。
 * @param {{ surfaceId: string, args: Record<string, unknown> }} item
 * @param {HTMLButtonElement} button
 */
async function say(item, button) {
  if (state.sessionId === null) return
  button.disabled = true
  $('say-note').textContent = `正在等助手调 ${toolNameOf(item.surfaceId)}…`
  const { body } = await request(DEV + '/tool', {
    method: 'POST',
    body: { name: toolNameOf(item.surfaceId), args: item.args, sessionId: state.sessionId },
  })
  const result = body?.result
  $('say-note').textContent =
    result?.status === 'ok'
      ? `工具已执行：${result.data?.surface ?? ''}（界面由 navigate 事件打开）`
      : `调用失败：${result?.message ?? '未知错误'}`
  button.disabled = false
}

void boot()

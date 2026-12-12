// @ts-check
/**
 * view 注册表：壳只认「view 名 → 渲染函数」这张表，不认识任何具体页面。
 *
 * 加一个页面的全部动作：插件包里提供一个 `{ name, render }`，在组合根把它放进表里。
 * 壳里不该再出现 `if (view === 'xxx')` —— 那正是这次重构要消掉的东西。
 *
 * 渲染函数是纯函数式的：拿事件、返回一个元素，不持有状态、不自己取数。
 * 未知 view 画一张兜底卡片而不是留白：少装一个插件时，人要一眼看出「这个面没有实现」。
 */
import { clockOf, short } from './format.mjs'

/**
 * 共享样式：两个静态壳与集成宿主注入同一份，页面在两处才长得一样。
 * A 股习惯：红涨绿跌。所有外部字符串一律按文本节点写入，不拼 HTML。
 */
export const VIEW_STYLES = `
.agentic-card { display: flex; flex-direction: column; gap: 6px; padding: 18px 16px; border: 1px solid #bfe3d2; border-radius: 10px; background: #fafdfb; }
.agentic-card strong { font-size: 22px; line-height: 1.3; letter-spacing: -0.5px; }
.agentic-card .agentic-meta { font-size: 11px; color: #6b7684; }
.agentic-quotes { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid #bfe3d2; border-radius: 10px; background: #fafdfb; }
.agentic-quotes-head, .agentic-files-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 11px; color: #6b7684; }
.agentic-quotes-head strong, .agentic-files-head strong { font-size: 13px; color: #1b232c; }
.agentic-quotes table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.agentic-quotes th, .agentic-quotes td { padding: 6px; text-align: right; white-space: nowrap; border-bottom: 1px solid #edf0f3; }
.agentic-quotes th { font-size: 10px; font-weight: 500; color: #6b7684; }
.agentic-quotes th:first-child, .agentic-quotes td:first-child { text-align: left; }
.agentic-quotes tbody tr:last-child td { border-bottom: none; }
.agentic-quotes .agentic-name { font-weight: 600; color: #111827; }
.agentic-quotes .agentic-code { margin-left: 5px; font-size: 10px; color: #6b7684; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.agentic-quotes .up { color: #c0392b; }
.agentic-quotes .down { color: #0f7b4f; }
.agentic-quotes .flat { color: #6b7684; }
.agentic-files { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid #bfe3d2; border-radius: 10px; background: #fafdfb; }
.agentic-files table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.agentic-files th, .agentic-files td { padding: 6px; text-align: right; white-space: nowrap; border-bottom: 1px solid #edf0f3; }
.agentic-files th { font-size: 10px; font-weight: 500; color: #6b7684; }
.agentic-files th:first-child, .agentic-files td:first-child { text-align: left; }
.agentic-files tbody tr:last-child td { border-bottom: none; }
.agentic-files .agentic-dir { color: #1b232c; font-weight: 600; }
.agentic-files .agentic-size { font-size: 11px; color: #6b7684; }
.agentic-files .agentic-pick-cell { width: 22px; padding-right: 0; }
.agentic-files .agentic-pick { margin: 0; cursor: pointer; accent-color: #0f7b4f; }
.agentic-files tr.agentic-in-chat td { background: #f0f9f4; }
.agentic-actions { display: flex; align-items: center; gap: 8px; }
.agentic-add { padding: 4px 12px; border: 1px solid #0f7b4f; border-radius: 6px; background: #0f7b4f; color: #fff; font-size: 12px; cursor: pointer; }
.agentic-add:disabled { border-color: #cbd5dd; background: #eef1f4; color: #9aa4b0; cursor: default; }
.agentic-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.agentic-chips-label { font-size: 10px; color: #6b7684; }
.agentic-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 2px 2px 8px; border: 1px solid #bfe3d2; border-radius: 999px; background: #f0f9f4; font-size: 11px; color: #0f5c3e; }
.agentic-chip-x { padding: 0 4px; border: 0; background: transparent; color: #6b7684; font-size: 13px; line-height: 1.2; cursor: pointer; }
.agentic-chip-clear { padding: 0; border: 0; background: transparent; color: #9a5b00; font-size: 11px; text-decoration: underline; cursor: pointer; }
.agentic-note { margin: 0; font-size: 11px; color: #9a5b00; }
.agentic-meta { font-size: 11px; color: #6b7684; }
.agentic-unknown { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 1px dashed #d5dae1; border-radius: 10px; background: #fff; color: #6b7684; }
.agentic-unknown strong { font-size: 13px; color: #9a5b00; }
`

/**
 * @typedef {(event: Record<string, any>, ctx?: Record<string, any>) => Element} ViewRender
 * @typedef {{ name: string, render: ViewRender }} View
 */

/**
 * 建一个 view 注册表。重名在装配期失败：两个插件抢同一个 view 名，页面上会随机胜出。
 *
 * @param {View[]} views
 */
export function createViewRegistry(views) {
  /** @type {Map<string, View>} */
  const map = new Map()
  for (const view of views) {
    if (view === null || typeof view !== 'object' || typeof view.name !== 'string' || view.name === '') {
      throw new TypeError('view 必须是 { name, render }')
    }
    if (typeof view.render !== 'function') throw new TypeError(`view ${view.name} 缺少 render`)
    if (map.has(view.name)) throw new TypeError(`view 重名：${view.name}`)
    map.set(view.name, view)
  }
  return {
    /** 已注册的 view 名，诊断用。 */
    names: () => [...map.keys()],
    /**
     * 把事件渲染进容器。返回实际命中的 view 名；未知时返回 null 并画出兜底卡片。
     *
     * `ctx` 是壳交给视图的接口：面登记投影（`surfaceSpec`）、当前已加入对话的项（`selected`）
     * 与提交函数（`saveSelection`）。视图自己不碰协议与栅栏。
     * @param {Element} container
     * @param {Record<string, any>} event
     * @param {Record<string, any>} [ctx]
     * @returns {string|null}
     */
    render(container, event, ctx) {
      const target = event?.target ?? {}
      const name = typeof target.view === 'string' ? target.view : ''
      const view = map.get(name)
      container.replaceChildren(view === undefined ? unknownCard(event) : view.render(event, ctx))
      return view === undefined ? null : name
    },
  }
}

/**
 * 建一个元素：文本一律走 textContent，外部字符串不当 HTML 插。
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
export function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className !== undefined && className !== '') node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * 未知 view 的兜底：说清是哪个面、哪个 view，附上事件时点。
 * @param {Record<string, any>} event
 * @returns {HTMLElement}
 */
function unknownCard(event) {
  const target = event?.target ?? {}
  const card = el('div', 'agentic-unknown')
  card.append(
    el('strong', '', '这个面没有对应的视图实现'),
    el('span', '', `面 ${String(event?.surface ?? '—')} · view ${String(target.view ?? '—')}`),
    el('span', 'agentic-meta', `会话 ${short(event?.sessionId)} · ${clockOf(new Date().toISOString())}`),
  )
  return card
}

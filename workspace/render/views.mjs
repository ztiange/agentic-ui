// @ts-check
/**
 * view 注册表：壳只认「view 名 → 渲染函数」这张表，不认识任何具体页面。
 *
 * 加一个页面的全部动作：插件包里提供一个 `{ name, render }`，在组合根把它放进表里。
 * 壳里不该再出现 `if (view === 'xxx')` —— 那正是这次重构要消掉的东西。
 *
 * DOM 视图返回元素，React 视图另提供更新上下文和卸载方法。取数由服务端完成。
 * 未知 view 画一张兜底卡片而不是留白：少装一个插件时，人要一眼看出「这个面没有实现」。
 */
import { clockOf, short } from './format.mjs'

export const VIEW_STYLES = `
.agentic-unknown { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 1px dashed #d5dae1; border-radius: 10px; background: #fff; color: #6b7684; }
.agentic-unknown span { white-space: pre-line; }
.agentic-unknown strong { font-size: 13px; color: #9a5b00; }
`

/**
 * @typedef {(event: Record<string, any>, ctx?: Record<string, any>) => (Element | { node: Element, dispose: () => void, update: (ctx: Record<string, any>) => void })} ViewRender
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
  /** @type {WeakMap<Element, () => void>} */
  const disposers = new WeakMap()
  /** @type {WeakMap<Element, (ctx: Record<string, any>) => void>} */
  const updates = new WeakMap()
  /** @param {Element} container */
  function clear(container) {
    disposers.get(container)?.()
    disposers.delete(container)
    updates.delete(container)
    container.replaceChildren()
  }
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
    clear,
    /** @param {Element} container @param {Record<string, any>} ctx */
    update(container, ctx) { updates.get(container)?.(ctx) },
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
      clear(container)
      const result = view === undefined ? unknownCard(event) : view.render(event, ctx)
      if ('node' in result) {
        container.replaceChildren(result.node)
        disposers.set(container, result.dispose)
        updates.set(container, result.update)
      } else {
        container.replaceChildren(result)
        // 旧 DOM 视图只在首次渲染时读取选中项，消费或移除后也要同步。
        if (event.surfaceSpec?.selection) updates.set(container, next => this.render(container, event, next))
      }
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
  if (typeof target.params?.summary === 'string') {
    card.append(el('strong', '', '视图不可用，已显示文字摘要'), el('span', '', target.params.summary))
    return card
  }
  card.append(
    el('strong', '', '这个面没有对应的视图实现'),
    el('span', '', `面 ${String(event?.surface ?? '—')} · view ${String(target.view ?? '—')}`),
    el('span', 'agentic-meta', `会话 ${short(event?.sessionId)} · ${clockOf(new Date().toISOString())}`),
  )
  return card
}

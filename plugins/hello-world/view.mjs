// @ts-check
/**
 * 问候页：一个框一句话。
 *
 * 内容全部来自 navigate 事件的 params；壳不知道「谁是张三」，也不知道该说什么。
 * 这里是「页面插件」最小的一档：一个 view 名、一个渲染函数。
 */
import { el } from '../../workspace/render/views.mjs'
import { clockOf, short } from '../../workspace/render/format.mjs'

export const helloView = {
  name: 'hello',
  /**
   * @param {Record<string, any>} event
   * @returns {Element}
   */
  render(event) {
    const params = event?.target?.params ?? {}
    const card = el('div', 'agentic-card')
    card.append(
      el('strong', '', String(params.message ?? '（这一面没有带内容）')),
      el(
        'span',
        'agentic-meta',
        `${String(event?.surface ?? '—')} · 会话 ${short(event?.sessionId)} · ${
          typeof params.opens === 'number' ? `第 ${params.opens} 次打开` : '—'
        } · ${clockOf(new Date().toISOString())}`,
      ),
    )
    return card
  },
}

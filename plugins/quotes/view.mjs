// @ts-check
/**
 * 行情页：表格里的每个字都来自 navigate 事件的 params，壳不自己取数、不自己算涨跌。
 *
 * 解析结果必须看得见：裸代码有歧义（`000001` 可以是上证指数也可以是平安银行），
 * 所以名称与代码一起显示，猜错了人一眼能看出来。
 *
 * 一律用 textContent 写格子 —— 这些字符串来自外部接口，不能当 HTML 插。
 */
import { el } from '../../workspace/render/views.mjs'
import { amountOf, clockOf, fixed, readTextList, short, signed, trendOf } from '../../workspace/render/format.mjs'

export const quotesView = {
  name: 'quotes',
  /**
   * @param {Record<string, any>} event
   * @returns {Element}
   */
  render(event) {
    const params = event?.target?.params ?? {}
    const quotes = Array.isArray(params.quotes) ? params.quotes : []
    const card = el('div', 'agentic-quotes')

    const head = el('div', 'agentic-quotes-head')
    const tradedAt = quotes.length > 0 ? quotes[0].tradedAt : null
    head.append(
      el('strong', '', params.defaulted === true ? '行情快照 · 默认看板' : '行情快照'),
      el('span', '', `${String(params.source ?? '来源未知')} · 行情时点 ${tradedAt ?? '—'} · 读取于 ${clockOf(params.asOf)}`),
    )
    card.append(head, table(quotes))

    const notes = notesOf(params)
    if (notes.length > 0) card.append(el('p', 'agentic-note', notes.join('；')))
    card.append(
      el('span', 'agentic-meta', `${String(event?.surface ?? '—')} · 会话 ${short(event?.sessionId)} · ${clockOf(new Date().toISOString())}`),
    )
    return card
  },
}

/**
 * 行情表：宽版八列；集成宿主的窄栏只放前四列（见它的 view 实现）。
 * @param {any[]} quotes
 * @returns {HTMLTableElement}
 */
function table(quotes) {
  const node = el('table')
  const head = el('tr')
  for (const label of ['名称 / 代码', '最新', '涨跌', '涨跌幅', '今开', '最高', '最低', '成交额']) {
    head.append(el('th', '', label))
  }
  const thead = el('thead')
  thead.append(head)
  const tbody = el('tbody')
  for (const quote of quotes) tbody.append(row(quote))
  node.append(thead, tbody)
  return /** @type {HTMLTableElement} */ (node)
}

/**
 * @param {any} quote
 * @returns {HTMLTableRowElement}
 */
function row(quote) {
  const tr = el('tr')
  const name = el('td')
  name.append(el('span', 'agentic-name', String(quote?.name ?? '—')), el('span', 'agentic-code', String(quote?.symbol ?? '')))
  const trend = trendOf(quote?.change)
  tr.append(
    name,
    cell(fixed(quote?.price), trend),
    cell(signed(quote?.change), trend),
    cell(signed(quote?.changePct, '%'), trend),
    cell(fixed(quote?.open)),
    cell(fixed(quote?.high)),
    cell(fixed(quote?.low)),
    cell(amountOf(quote?.amount)),
  )
  return /** @type {HTMLTableRowElement} */ (tr)
}

/**
 * @param {string} text
 * @param {string} [className]
 * @returns {HTMLElement}
 */
function cell(text, className) {
  return el('td', className, text)
}

/**
 * 没认出来 / 接口没给 / 超出上限：三类都如实列出来，页面上看得见。
 * @param {Record<string, any>} params
 * @returns {string[]}
 */
function notesOf(params) {
  const notes = []
  const unresolved = readTextList(params.unresolved)
  const missing = readTextList(params.missing)
  const skipped = readTextList(params.skipped)
  if (unresolved.length > 0) notes.push(`没认出来的标的：${unresolved.join('、')}`)
  if (missing.length > 0) notes.push(`接口没给数据的代码：${missing.join('、')}`)
  if (skipped.length > 0) notes.push(`一次最多查 8 个，没查：${skipped.join('、')}`)
  return notes
}

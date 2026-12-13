import { defineRenderer, type Infer, type RendererProps } from '../../src/client.ts'
import { board, MAX_SYMBOLS } from './schema.ts'

const columns = ['名称 / 代码', '最新', '涨跌', '涨跌幅', '今开', '最高', '最低', '成交额']

function price(value: number | null, signed = false, unit = '') {
  return value === null ? '—' : (signed && value > 0 ? '+' : '') + value.toFixed(2) + unit
}

function amount(value: number | null) {
  if (value === null) return '—'
  if (value >= 1e8) return price(value / 1e8, false, '亿')
  if (value >= 1e4) return price(value / 1e4, false, '万')
  return value.toFixed(0)
}

export function QuotesCard({ data }: RendererProps<Infer<typeof board>>) {
  const notes = [
    data.unresolved.length ? '未识别 · ' + data.unresolved.join('、') : '',
    data.missing.length ? '暂无数据 · ' + data.missing.join('、') : '',
    data.skipped.length ? `仅查询前 ${MAX_SYMBOLS} 个，已跳过 ` + data.skipped.join('、') : '',
  ].filter(Boolean)
  return <article className="agentic-quotes">
    <style>{styles}</style>
    <header><strong>{data.defaulted ? '行情快照 · 默认看板' : '行情快照'}</strong>
      <span>行情时点 {data.quotes[0].tradedAt ?? '—'}</span></header>
    <div className="aq-grid">
      <table>
        <thead><tr>{columns.map(title => <th key={title}>{title}</th>)}</tr></thead>
        <tbody>{data.quotes.map(q => <tr key={q.symbol} className={!q.change ? '' : q.change > 0 ? 'aq-up' : 'aq-down'}>
          <td><strong>{q.name}</strong><small>{q.symbol}</small></td>
          <td>{price(q.price)}</td><td>{price(q.change, true)}</td>
          <td><b>{price(q.changePct, true, '%')}</b></td>
          <td>{price(q.open)}</td><td>{price(q.high)}</td><td>{price(q.low)}</td><td>{amount(q.amount)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {notes.map(note => <p key={note}>{note}</p>)}
    <footer>{data.source} · 读取于 {new Date(data.asOf).toLocaleTimeString('zh-CN', { hour12: false })}</footer>
  </article>
}

export default defineRenderer({
  id: 'quotes', schema: board, component: QuotesCard,
  examples: [{ surfaceId: 'market.quotes', say: '看下最新的上证指数', args: { symbols: ['上证指数'] } }],
})

const styles = `
.agentic-quotes {container-type:inline-size;flex:none;overflow:hidden;background:#fff;border:1px solid #d9e3ef;border-radius:14px;color:#203454;font:13px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
.agentic-quotes header,.agentic-quotes footer {display:flex;flex-wrap:wrap;gap:3px 14px;justify-content:space-between;align-items:center;padding:14px 16px;background:#f4f7fc;color:#556887;font-size:11px}
.agentic-quotes header strong {font-size:15px;color:#203454}
.agentic-quotes .aq-grid {overflow:auto}
.agentic-quotes table {width:100%;border-collapse:collapse;white-space:nowrap;font-size:12px}
.agentic-quotes :is(th,td) {text-align:right;padding:12px 5px;border-top:1px solid #e9edf5}
.agentic-quotes th {font-size:11px;color:#617089;font-weight:500}
.agentic-quotes :is(th,td):first-child {text-align:left;padding-left:12px}
.agentic-quotes :is(th,td):last-child {padding-right:12px}
.agentic-quotes small {display:block;color:#64748b;font:11px/1.5 ui-monospace,monospace}
.agentic-quotes .aq-up {--tone:#c43543;--tint:#fff0ef}
.agentic-quotes .aq-down {--tone:#08795a;--tint:#e5f7ef}
.agentic-quotes td:nth-child(n+2):nth-child(-n+4) {color:var(--tone,inherit)}
.agentic-quotes b {background:var(--tint,#f1f4f9);border-radius:6px;padding:4px}
.agentic-quotes p {margin:0;padding:6px 12px;color:#874800;background:#fff8e6;font-size:12px;overflow-wrap:anywhere}
@container (max-width:530px) {
 .agentic-quotes :is(th,td):nth-child(n+5) {display:none}
 .agentic-quotes :is(th,td):nth-child(4) {padding-right:10px}
 .agentic-quotes :is(th,td) {padding:10px 3px}
}
`

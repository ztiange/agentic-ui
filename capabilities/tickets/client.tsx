import { useState } from 'react'
import { defineRenderer, formActions, type FormState } from '../../src/client.ts'
import { ticket } from './schema.ts'

function Editor({ sessionId, form }: { sessionId: string, form: FormState }) {
  const actions = formActions(sessionId, form)
  const [note, setNote] = useState(String(form.draft.note ?? ''))
  const [decision, setDecision] = useState(String(form.draft.decision ?? ''))
  const [pending, setPending] = useState<{ summary: string, confirmationId: string }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const fields = Object.entries({ note, decision }).filter(([,value]) => value.trim())
  async function run(request: Promise<any>) {
    setBusy(true)
    setMessage('')
    try {
      const { result } = await request
      setPending(result?.state === 'pending' ? result : undefined)
      if (result?.reason) setMessage(result.reason)
    } catch (error) {
      setPending(undefined)
      setMessage(error instanceof Error ? error.message : '提交失败')
    } finally { setBusy(false) }
  }
  return <fieldset disabled={busy} style={{ display: 'grid', gap: 10, border: 0, padding: 0, minWidth: 0 }}>
    {form.proposal && <div style={{ background: '#edf4ff', padding: 12, borderRadius: 8 }}>
      <strong>助手建议的备注</strong>
      <p>{String(form.proposal.payload.note)}</p>
      <button onClick={() => run(actions.settle('accepted'))}>采用</button>{' '}
      <button onClick={() => run(actions.settle('dismissed'))}>忽略</button>
    </div>}
    {form.writable.includes('note') && <label>办理备注
      <textarea rows={3} maxLength={500} style={{ display: 'block', width: '100%', boxSizing: 'border-box',
        border: '1px solid #bdcbd9', borderRadius: 7, padding: 9, font: 'inherit' }}
        value={note} onChange={event => { setNote(event.target.value); setPending(undefined) }} />
    </label>}
    {form.writable.includes('decision') && <label>分诊结果　<select value={decision}
      onChange={event => { setDecision(event.target.value); setPending(undefined) }}>
      <option value="">请选择</option><option value="accepted">受理</option><option value="rejected">退回</option>
    </select></label>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {form.writable.length > 0 && <button onClick={() => run(actions.edit(Object.fromEntries(fields)))}>保存草稿</button>}
      {form.canDiscard && <button onClick={() => run(actions.discard())}>关闭表单</button>}
      {form.actions.map(action => <button key={action.actionId} onClick={() => run(actions.submit(
        action.actionId, Object.fromEntries(fields.filter(([name]) => action.writable.includes(name))),
      ))}>{action.label}</button>)}
    </div>
    {pending && <div role="alert"><p>{pending.summary}</p>
      <button onClick={() => run(actions.confirm(pending.confirmationId))}>确认办理</button>{' '}
      <button onClick={() => run(actions.edit(Object.fromEntries(fields)))}>取消</button>
    </div>}
    {message && <div role="alert" style={{ color: '#a33' }}>{message}</div>}
    {form.draftVersion > 0 && <small>最近保存的草稿 · 第 {form.draftVersion} 版</small>}
  </fieldset>
}

export default defineRenderer({
  id: 'ticket', schema: ticket,
  examples: [{ surfaceId: 'ticket.detail', say: '查看工单 T-1001', args: { ticketId: 'T-1001' } }],
  component({ sessionId, data, form }) {
    return <article style={{ display: 'grid', gap: 12, padding: 16, border: '1px solid #dbe3ef',
      borderRadius: 12, background: '#fff', color: '#192d49', overflowWrap: 'anywhere', fontSize: 14 }}>
      <small style={{ color: '#28684e' }}>{data.id}　·　{({ pending: '待分诊', accepted: '已受理', rejected: '已退回' })[data.state]}</small>
      <strong style={{ fontSize: 19 }}>{data.title}</strong>
      <div>{data.description}</div>
      {data.notes.map((note, i) => <div key={i} style={{ borderLeft: '3px solid #95b7ee', paddingLeft: 8 }}>{note}</div>)}
      {form && <Editor key={[sessionId, form.generation, form.draftVersion].join('-')} sessionId={sessionId} form={form} />}
    </article>
  },
})

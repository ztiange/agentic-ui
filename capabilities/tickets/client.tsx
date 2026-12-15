import { useEffect, useRef, useState } from 'react'
import {
  defineRenderer, formActions, type FormMountContext, type FormState,
} from '../../src/client.ts'
import type { Path } from '../../src/form/types.ts'
import {
  createTicketEditorStore, createTicketFormAdapter, TICKET_DESCRIPTOR,
  ticketFieldsOf, type TicketEditorStore,
} from './form.client.ts'
import { ticket } from './schema.ts'

function Editor({ sessionId, form, formMount }: {
  sessionId: string, form: FormState, formMount?: FormMountContext,
}) {
  const editable = form.editing?.supported === true
  const storeRef = useRef<TicketEditorStore | null>(null)
  if (!storeRef.current) {
    storeRef.current = createTicketEditorStore(editable ? {} : {
      note: String(form.draft.note ?? ''),
      decision: String(form.draft.decision ?? ''),
    })
  }
  const store = storeRef.current
  const [note, setNoteState] = useState(store.note)
  const [decision, setDecisionState] = useState(store.decision)
  const [pending, setPending] = useState<{ summary: string, confirmationId: string }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const legacyVersion = useRef(form.draftVersion)
  const actions = formActions(sessionId, form)

  function emit(paths: Path[], source: 'user' | 'proposal') {
    if (!formMount) return
    for (const listener of store.listeners) listener({
      bindingId: formMount.bindingId ?? '', type: 'change', paths, source,
    })
  }

  useEffect(() => {
    if (!editable || !formMount) return
    const adapter = createTicketFormAdapter(store, {
      notify: emit, setNote: setNoteState, bindingId: () => formMount.bindingId,
    })
    return formMount.register({
      descriptor: structuredClone(TICKET_DESCRIPTOR),
      adapter,
      subscribe(listener) {
        store.listeners.add(listener)
        return () => { store.listeners.delete(listener) }
      },
    })
  }, [editable, formMount, store])

  useEffect(() => {
    if (editable) return
    if (legacyVersion.current === form.draftVersion) return
    legacyVersion.current = form.draftVersion
    const nextNote = String(form.draft.note ?? '')
    const nextDecision = String(form.draft.decision ?? '')
    store.note = nextNote
    store.decision = nextDecision
    setNoteState(nextNote)
    setDecisionState(nextDecision)
    setPending(undefined)
  }, [editable, form.draftVersion, form.draft.note, form.draft.decision, store])

  function changeNote(value: string) {
    store.note = value
    setNoteState(value)
    setPending(undefined)
    if (editable) emit(['/note'], 'user')
  }

  function changeDecision(value: string) {
    store.decision = value
    setDecisionState(value)
    setPending(undefined)
    if (editable) emit(['/decision'], 'user')
  }

  function currentFields(actionWritable?: readonly string[]) {
    return ticketFieldsOf(store, actionWritable)
  }

  async function run(request: Promise<any>) {
    setBusy(true)
    setMessage('')
    try {
      const { result } = await request
      setPending(result?.state === 'pending' ? result : undefined)
      if (result?.reason) setMessage(result.reason)
      else if (result?.state === 'committed' && result.data?.message) setMessage(String(result.data.message))
    } catch (error) {
      setPending(undefined)
      setMessage(error instanceof Error ? error.message : '提交失败')
    } finally { setBusy(false) }
  }

  return <fieldset disabled={busy} style={{ display: 'grid', gap: 10, border: 0, padding: 0, minWidth: 0 }}>
    {!editable && form.proposal && <div style={{ background: '#edf4ff', padding: 12, borderRadius: 8 }}>
      <strong>助手建议的备注</strong>
      <p>{String(form.proposal.payload.note)}</p>
      <button onClick={() => run(actions.settle('accepted'))}>采用</button>{' '}
      <button onClick={() => run(actions.settle('dismissed'))}>忽略</button>
    </div>}
    {form.writable.includes('note') && <label>办理备注
      <textarea rows={3} maxLength={500} style={{ display: 'block', width: '100%', boxSizing: 'border-box',
        border: '1px solid #bdcbd9', borderRadius: 7, padding: 9, font: 'inherit' }}
        value={note}
        onChange={event => changeNote(event.target.value)}
        onCompositionEnd={event => changeNote(event.currentTarget.value)} />
    </label>}
    {form.writable.includes('decision') && <label>分诊结果　<select value={decision}
      onChange={event => changeDecision(event.target.value)}>
      <option value="">请选择</option><option value="accepted">受理</option><option value="rejected">退回</option>
    </select></label>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {!editable && form.writable.length > 0 && <button onClick={() => run(actions.edit(currentFields()))}>保存草稿</button>}
      {form.canDiscard && <button onClick={() => run(actions.discard())}>关闭表单</button>}
      {form.actions.map(action => <button key={action.actionId} onClick={() => run(actions.submit(
        action.actionId, currentFields(action.writable),
      ))}>{action.label}</button>)}
    </div>
    {pending && <div role="alert"><p>{pending.summary}</p>
      <button onClick={() => run(actions.confirm(pending.confirmationId))}>确认办理</button>{' '}
      <button onClick={() => editable ? setPending(undefined) : run(actions.edit(currentFields()))}>取消</button>
    </div>}
    {message && <div role="alert" style={{ color: '#a33' }}>{message}</div>}
    {form.draftVersion > 0 && <small>最近保存的草稿 · 第 {form.draftVersion} 版</small>}
  </fieldset>
}

export default defineRenderer({
  id: 'ticket', schema: ticket,
  examples: [{ surfaceId: 'ticket.detail', say: '查看工单 T-1001', args: { ticketId: 'T-1001' } }],
  component({ sessionId, data, form, formMount }) {
    return <article style={{ display: 'grid', gap: 12, padding: 16, border: '1px solid #dbe3ef',
      borderRadius: 12, background: '#fff', color: '#192d49', overflowWrap: 'anywhere', fontSize: 14 }}>
      <small style={{ color: '#28684e' }}>{data.id}　·　{({ pending: '待分诊', accepted: '已受理', rejected: '已退回' })[data.state]}</small>
      <strong style={{ fontSize: 19 }}>{data.title}</strong>
      <div>{data.description}</div>
      {data.notes.map((note, i) => <div key={i} style={{ borderLeft: '3px solid #95b7ee', paddingLeft: 8 }}>{note}</div>)}
      {form && <Editor key={[sessionId, form.instanceId ?? form.generation].join('-')}
        sessionId={sessionId} form={form} formMount={formMount} />}
    </article>
  },
})

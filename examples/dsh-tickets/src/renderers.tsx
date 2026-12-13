import { useState } from 'react'
import { defineRenderer, formActions, type FormState } from '@agentic-ui/sdk/client'
import { detail } from './schema.ts'

function Editor({ sessionId, form }: { sessionId: string, form: FormState }) {
  const [value, setValue] = useState(String(form.draft.note ?? ''))
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const actions = formActions(sessionId, form)
  const suggested = form.proposal?.payload.note
  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setMessage('')
    try { await action() }
    catch (error) { setMessage(error instanceof Error ? error.message : '操作失败') }
    finally { setBusy(false) }
  }
  return <fieldset disabled={busy} style={{ display: 'grid', gap: 10, border: 0, padding: 0 }}>
    {typeof suggested === 'string' && <aside>
      <strong>建议将回访备注改为</strong>
      <p style={{ whiteSpace: 'pre-wrap' }}>{suggested}</p>
      <button onClick={() => run(() => actions.settle('accepted'))}>采用建议</button>{' '}
      <button onClick={() => run(() => actions.settle('dismissed'))}>忽略</button>
    </aside>}
    <label>回访备注
      <textarea rows={4} maxLength={500} value={value} style={{ display: 'block', width: '100%' }}
        onChange={event => setValue(event.currentTarget.value)} />
    </label>
    <button disabled={value === (form.draft.note ?? '')} onClick={() => run(() => actions.edit({ note: value }))}>
      保存草稿
    </button>
    <small role="status">{message || '示例只保存会话草稿，不会发送给客户。'}</small>
  </fieldset>
}

const editor = defineRenderer({
  id: 'followup.editor', schema: detail,
  examples: [{ surfaceId: 'followup.detail', say: '打开工单回访记录', args: {} }],
  component: ({ data, sessionId, form }) => <section>
    <h3>{data.ticket} · {data.title}</h3>
    {form && <Editor key={[sessionId, form.generation, form.draftVersion].join('/')} sessionId={sessionId} form={form} />}
  </section>,
})

export default { followup: [editor] }

import { useEffect, useRef, useState } from 'react'
import {
  defineRenderer, formActions,
  type FormEvent, type FormMountContext, type FormState,
} from '@agentic-ui/sdk/client'
import { detail } from './schema.ts'
import { createFollowupFormAdapter, FOLLOWUP_DESCRIPTOR } from './form.ts'

function Editor({ sessionId, form, formMount }: {
  sessionId: string, form: FormState, formMount?: FormMountContext,
}) {
  const editable = form.editing?.supported === true
  const [value, setValue] = useState(editable ? '' : String(form.draft.note ?? ''))
  const valueRef = useRef(value)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const listeners = useRef(new Set<(event: FormEvent) => void>())
  const actions = formActions(sessionId, form)
  const suggested = form.proposal?.payload.note

  function update(next: string) {
    valueRef.current = next
    setValue(next)
  }

  function notify(source: 'user' | 'proposal') {
    const bindingId = formMount?.bindingId ?? ''
    for (const listener of listeners.current) {
      listener({ bindingId, type: 'change', paths: ['/note'], source })
    }
  }

  function change(next: string) {
    update(next)
    if (editable) notify('user')
  }

  useEffect(() => {
    if (!editable || !formMount) return
    const adapter = createFollowupFormAdapter({
      getValue: () => valueRef.current,
      setValue: update,
      bindingId: () => formMount.bindingId,
      notify: (_paths, source) => notify(source),
    })
    const dispose = formMount.register({
      descriptor: structuredClone(FOLLOWUP_DESCRIPTOR),
      adapter,
      subscribe(listener) {
        listeners.current.add(listener)
        return () => { listeners.current.delete(listener) }
      },
    })
    return () => {
      listeners.current.clear()
      dispose()
    }
  }, [editable, formMount])

  useEffect(() => {
    if (editable) return
    update(String(form.draft.note ?? ''))
  }, [editable, form.draftVersion, form.draft.note])

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setMessage('')
    try { await action() }
    catch (error) { setMessage(error instanceof Error ? error.message : '操作失败') }
    finally { setBusy(false) }
  }
  return <fieldset disabled={busy} style={{ display: 'grid', gap: 10, border: 0, padding: 0 }}>
    {!editable && typeof suggested === 'string' && <aside>
      <strong>建议将回访备注改为</strong>
      <p style={{ whiteSpace: 'pre-wrap' }}>{suggested}</p>
      <button onClick={() => run(() => actions.settle('accepted'))}>采用建议</button>{' '}
      <button onClick={() => run(() => actions.settle('dismissed'))}>忽略</button>
    </aside>}
    <label>回访备注
      <textarea rows={4} maxLength={500} value={value} style={{ display: 'block', width: '100%' }}
        onChange={event => change(event.currentTarget.value)} />
    </label>
    {!editable && <button disabled={value === String(form.draft.note ?? '')}
      onClick={() => run(() => actions.edit({ note: value }))}>
      保存草稿
    </button>}
    <small role="status">{message || (editable
      ? '输入保留在当前表单；采用或忽略建议不会发送给客户。'
      : '示例只保存会话草稿，不会发送给客户。')}</small>
  </fieldset>
}

const editor = defineRenderer({
  id: 'followup.editor', schema: detail,
  examples: [{ surfaceId: 'followup.detail', say: '打开工单回访记录', args: {} }],
  component: ({ data, sessionId, form, formMount }) => <section>
    <h3>{data.ticket} · {data.title}</h3>
    {form && <Editor key={[sessionId, form.instanceId ?? form.generation].join('/')}
      sessionId={sessionId} form={form} formMount={formMount} />}
  </section>,
})

export default { followup: [editor] }

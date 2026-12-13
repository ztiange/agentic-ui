# 表单、建议与业务动作

## 把详情视图改成可填写表单

以创建脚本的 `orders_open` 为例。保留 `detail` 作为界面数据，另在共享契约声明 `export const fields = object({ note: string().maxLength(500) })`。在服务端导入 `fields`，将打开工具的 `surface` 改为以下声明。纯查询工具保持不变。

```ts
surface: {
  kind: 'form', id: 'orders.detail', title: '订单备注',
  rendererId: 'orders.card', dataSchema: detail,
  fields, agentFields: ['note'], actions: [],
}
```

`agentFields` 是允许模型提出建议的字段。运行时自动提供 `draft`，不要在 Resolver 的 `input` 中声明它。模型调用 `orders_open({ recordId: 'R-1001', draft: { note: '请核对抬头' } })` 只能生成建议。无业务动作的 `actions: []` 允许编辑会话草稿。

## 两阶段填写

运行时维护建议和草稿，当前版本由各个 Renderer 展示差异和提供按钮。只从已确认的 `form.draft` 或原始业务数据初始化输入框，单独展示 `form.proposal.payload`。对多字段建议逐项展示旧值和新值，保留未涉及的字段。

下面是单字段编辑器。将它放在 `src/renderers.tsx` 中，在 `defineRenderer` 的 `component` 中使用。收到新建议时保留当前输入，草稿版本更新后再同步。用户有未保存输入时先说明采用建议会覆盖哪些内容。

```tsx
import { useState } from 'react'
import { formActions, type FormState } from '@agentic-ui/sdk/client'

function Note({ sessionId, form }: { sessionId: string, form: FormState }) {
  const actions = formActions(sessionId, form)
  const [value, setValue] = useState(String(form.draft.note ?? ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const suggested = form.proposal?.payload.note
  const writable = form.writable.includes('note')
  async function run(send: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try { await send() }
    catch (e) { setError(e instanceof Error ? e.message : '操作失败') }
    finally { setBusy(false) }
  }
  return <fieldset disabled={busy}>
    <label>备注<input value={value} readOnly={!writable}
      onChange={e => setValue(e.currentTarget.value)} /></label>
    {typeof suggested === 'string' && <aside>
      <p>建议将备注从「{value}」改成「{suggested}」</p>
      <button type="button" disabled={!writable}
        onClick={() => run(() => actions.settle('accepted'))}>采用</button>
      <button type="button" onClick={() => run(() => actions.settle('dismissed'))}>忽略</button>
    </aside>}
    <button type="button" disabled={!writable || !!form.proposal}
      onClick={() => run(() => actions.edit({ note: value }))}>保存草稿</button>
    {error && <p role="alert">{error}</p>}
  </fieldset>
}
```

```tsx
component: ({ data, sessionId, form }) => <article>
  <h3>{data.title}</h3>
  {form && <Note key={[sessionId, form.generation, form.draftVersion].join('/')}
    sessionId={sessionId} form={form} />}
</article>,
```

采用后由宿主刷新草稿，忽略后保持原值。多字段表单调用 `edit` 时传完整的可写草稿。编辑与采用都不能调用业务写入接口。过期建议或版本冲突时保留错误信息，读取新快照后让用户重新核对。

## 需要真实写入时

1. 在服务端通过 `defineAction` 声明 `id`、`label`、`inputFrom(fields)` 和 `executor: { input, output, execute }`。把动作放入表单的 `actions`。让 Resolver 返回 `{ data, binding: { targetRef, revision, offers } }`。例如 `offers: [{ actionId: 'saveNote', writable: ['note'] }]`。业务服务根据操作者、对象和状态计算授权。
2. 组件按 `form.actions` 和 `form.writable` 渲染。用户点击业务按钮才调用 `actions.submit(actionId, fields)`，只传该动作允许的字段。读取返回值的 `result.state`。服务端使用 `WriteContext` 的 `actorId`、`targetRef`、`expectedRevision` 和 `submissionId` 校验权限、版本与幂等性。
3. 业务要求二次确认时，首次执行返回 `{ state: 'pending', summary, credential, expiresAt }`。仅声明 `requiresConfirmation` 不会自动阻止写入。浏览器展示 `result.summary`，用户明确确认后调用 `actions.confirm(result.confirmationId)`。凭据留在服务端，由执行器复核。只有 `committed` 表示完成，`conflict` 或 `rejected` 应显示原因。

验证建议出现前后、采用、忽略、不可写字段、会话切换和过期请求。用写入桩计数，确保采用和保存草稿均为零次业务写入，确认动作最多生效一次。

# 表单、建议与业务动作

## 把详情视图改成可填写表单

以创建脚本的 `orders_open` 为例。保留 `detail` 作为界面数据，另在共享契约声明 `export const fields = object({ note: string().maxLength(500) })`。在服务端导入 `fields`，在 `surface` 中声明表单字段、读取范围和建议范围。纯查询工具保持不变。

```ts
surface: {
  kind: 'form', id: 'orders.detail', title: '订单备注',
  rendererId: 'orders.card', dataSchema: detail,
  fields, agentFields: ['note'], actions: [],
  readable: ['/note'],
  suggestible: ['/note'],
  dependencies: { '/note': [] },
}
```

- `fields` 是编辑数据契约；`readable` 是模型可读取的 JSON Pointer 路径。未声明 `readable` 的旧表单不会向模型暴露未提交输入。
- `suggestible` 是模型可建议修改的路径，必须落在 `readable` 范围内且当前可写；`agentFields` 保留原有声明，迁移表单以 `suggestible` 为准。
- `dependencies` 列出计算每个建议目标所依赖的其他路径；空数组表示只依赖目标自身。
- 声明 `readable` 后，运行时为该会话注册 `form_get_values` 和 `form_propose`，并拒绝旧 `draft` 参数。`form_propose` 只接受 `changes`：字段对象，或 `add / replace / remove` 的 JSON Patch 数组。

## 在组件中接入适配器

当前输入留在组件本地，不需要先保存草稿。组件挂载时调用 `formMount.register()` 提供适配器；`defineRenderer` 会自动在组件后追加共享建议面板，不需要自己写「采用」「忽略」按钮。适配器的 `applyChanges()` 必须把预期值核对与局部更新放在同一次同步更新中，不能等待异步校验后再覆盖用户的最新输入。

下面把单字段备注表单放在 `src/renderers.tsx`。仓库中的完整示例位于 `examples/dsh-tickets/src/form.ts` 和 `examples/dsh-tickets/src/renderers.tsx`。

```tsx
import { useEffect, useRef, useState } from 'react'
import {
  defineRenderer, type AgenticFormAdapter, type ApplyRequest, type ApplyResult,
  type FormChanges, type FormDescriptor, type FormEvent, type FormMountContext,
  type FormState, type JSONObject, type ValidationResult,
} from '@agentic-ui/sdk/client'
import { detail } from './schema.ts'

const descriptor: FormDescriptor = {
  id: 'orders.detail',
  title: '订单备注',
  schema: {
    type: 'object',
    properties: { note: { type: 'string', title: '订单备注', maxLength: 500 } },
    additionalProperties: false,
  },
  readable: ['/note'],
  suggestible: ['/note'],
  dependencies: { '/note': [] },
}

function noteOf(current: string, changes: FormChanges):
  { ok: true, value: string } | { ok: false, message: string } {
  const ops = Array.isArray(changes)
    ? changes
    : Object.entries(changes).map(([key, value]) => ({ op: 'add' as const, path: '/' + key, value }))
  if (!ops.length) return { ok: false, message: '没有需要修改的备注' }
  let value = current
  for (const op of ops) {
    if (!op || typeof op !== 'object' || typeof op.path !== 'string') return { ok: false, message: '修改格式不合法' }
    if (op.path !== '/note') return { ok: false, message: '当前表单只允许修改备注' }
    if (op.op === 'remove') return { ok: false, message: '备注不能删除，请改为空字符串' }
    if (op.op !== 'add' && op.op !== 'replace') return { ok: false, message: '不支持的修改操作' }
    if (typeof op.value !== 'string') return { ok: false, message: '备注必须是文字' }
    if (op.value.length > 500) return { ok: false, message: '备注不能超过 500 字' }
    value = op.value
  }
  return { ok: true, value }
}

function createAdapter(options: {
  getValue(): string
  setValue(value: string): void
  bindingId(): string | undefined
  notify(source: 'user' | 'proposal'): void
}): AgenticFormAdapter {
  const applied = new Map<string, { fingerprint: string, result: ApplyResult }>()
  return {
    describe: () => structuredClone(descriptor),
    async getValues(): Promise<JSONObject> {
      return { note: options.getValue() }
    },
    async validate(changes: FormChanges): Promise<ValidationResult> {
      const next = noteOf(options.getValue(), changes)
      return next.ok
        ? { valid: true }
        : { valid: false, issues: [{ path: '/note', message: next.message }] }
    },
    async applyChanges(request: ApplyRequest): Promise<ApplyResult> {
      const binding = options.bindingId()
      if (binding && request.bindingId !== binding) return { state: 'stale' }
      const key = request.bindingId + '\u0000' + request.requestId
      const fingerprint = JSON.stringify([request.changes, request.expected])
      const prior = applied.get(key)
      if (prior) {
        return prior.fingerprint === fingerprint
          ? structuredClone(prior.result)
          : { state: 'rejected', issues: [{ message: '同一请求编号不能用于不同内容' }] }
      }
      const next = noteOf(options.getValue(), request.changes)
      if (!next.ok) return { state: 'rejected', issues: [{ message: next.message }] }
      const current = options.getValue()
      const expected = request.expected.find(item => item.path === '/note')
      if (!expected) return { state: 'rejected', issues: [{ message: '缺少备注的预期值' }] }
      if (next.value !== current && (!expected.exists || expected.value !== current)) {
        return { state: 'conflict', paths: ['/note'] }
      }
      const result: ApplyResult = next.value === current
        ? { state: 'unchanged' }
        : { state: 'applied', paths: ['/note'] }
      if (next.value !== current) {
        options.setValue(next.value)
        options.notify('proposal')
      }
      applied.set(key, { fingerprint, result: structuredClone(result) })
      return structuredClone(result)
    },
  }
}

function Note({ form, formMount }: { form: FormState, formMount?: FormMountContext }) {
  const editable = form.editing?.supported === true
  const [value, setValue] = useState(editable ? '' : String(form.draft.note ?? ''))
  const valueRef = useRef(value)
  const listeners = useRef(new Set<(event: FormEvent) => void>())

  function update(next: string) {
    valueRef.current = next
    setValue(next)
  }

  function notify(source: 'user' | 'proposal') {
    for (const listener of listeners.current) {
      listener({ bindingId: formMount?.bindingId ?? '', type: 'change', paths: ['/note'], source })
    }
  }

  useEffect(() => {
    if (!editable || !formMount) return
    return formMount.register({
      descriptor: structuredClone(descriptor),
      adapter: createAdapter({
        getValue: () => valueRef.current,
        setValue: update,
        bindingId: () => formMount.bindingId,
        notify,
      }),
      subscribe(listener) {
        listeners.current.add(listener)
        return () => { listeners.current.delete(listener) }
      },
    })
  }, [editable, formMount])

  return <label>订单备注
    <textarea rows={4} maxLength={500} value={value}
      onChange={event => {
        update(event.currentTarget.value)
        if (editable) notify('user')
      }} />
  </label>
}

const editor = defineRenderer({
  id: 'orders.card', schema: detail,
  component: ({ data, sessionId, form, formMount }) => <section>
    <h3>{data.id}</h3>
    {form && <Note key={[sessionId, form.instanceId ?? form.generation].join('/')}
      form={form} formMount={formMount} />}
  </section>,
})
```

要点：

- `getValues()` 返回完整授权 JSON，包含未提交输入和未改动字段。用 ref 读取最新状态，避免闭包拿到旧值。
- `validate()` 只在副本上校验本次增量及其联动。分步填写时，不要因为与建议无关的必填项未填而拒绝润色建议；完整必填校验留给正式业务动作。
- 如果校验会联动改动其他可编辑字段，返回 `{ valid: true, effects: [...] }`，运行时会把联动合入候选、重新核对权限，并纳入用户确认。
- `applyChanges()` 核对绑定、`expected`、权限和局部写入必须在同一次同步更新中完成。按 `bindingId + requestId` 保存结果，同一编号同内容重试返回原结果，不能重复插入数组或重放未知写入。
- 组件用 `sessionId + form.instanceId` 保持同一表单实例稳定，刷新导航事件时不能重建编辑器；实例真正变化时才换 key 重新挂载。

## 业务动作与提交

编辑协作只改界面值，不写入业务记录。需要真实写入时仍使用 Action：

1. 在服务端通过 `defineAction` 声明 `id`、`label`、`inputFrom(fields)` 和 `executor: { input, output, execute }`，放入表单的 `actions`。让 Resolver 返回 `{ data, binding: { targetRef, revision, offers } }`，例如 `offers: [{ actionId: 'saveNote', writable: ['note'] }]`。业务服务根据操作者、对象和状态计算授权。
2. 组件按 `form.actions`、`form.actions[].writable` 和 `form.writable` 渲染。用户点击业务按钮才调用 `formActions(sessionId, form).submit(actionId, fields)`，只传该动作允许的当前字段，不读取旧草稿。服务端用 `WriteContext` 的 `actorId`、`targetRef`、`expectedRevision` 和 `submissionId` 校验权限、版本与幂等性。
3. 业务要求二次确认时，首次执行返回 `{ state: 'pending', summary, credential, expiresAt }`。浏览器展示 `result.summary`，用户明确确认后调用 `actions.confirm(result.confirmationId)`。迁移表单在确认前会按原动作重新读取浏览器当前值；材料发生变化会使旧确认失效并重新展示摘要。凭据留在服务端，只有 `committed` 表示完成。
4. 部分提交成功后保留绑定和未提交的其他输入。例如「保存备注」只写备注，分诊选择仍留在表单中，等待用户单独提交。

## 兼容旧插件

未声明 `readable` 的表单保持 v4 草稿路径：打开工具可带 `draft`，建议放在 `form.proposal.payload`，由组件调用 `actions.settle('accepted' | 'dismissed')`，并用 `actions.edit()` 保存运行时草稿。旧插件可以继续使用这些接口，但新表单不要在同一个 `surface` 上混用新旧路径；运行时会对迁移表单拒绝 `draft` 参数、`edit()` 和 `settle()`。

验证建议出现前后、采用、忽略、不可写字段、会话切换、冲突和过期请求。用写入桩计数，确保采用和忽略都是零次业务写入，只有用户发起 Action 才会进入执行器，确认动作最多生效一次。

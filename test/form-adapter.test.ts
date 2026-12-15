import test from 'node:test'
import assert from 'node:assert/strict'
import { cloneJson } from '../src/form/core.ts'
import { createApplyRequestIds, formRequest } from '../src/form/browser.ts'
import {
  createTicketEditorStore, createTicketFormAdapter, TICKET_DESCRIPTOR, ticketFormFields,
} from '../capabilities/tickets/form.client.ts'
import { createFormHarness, waitFor } from './support/form.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(ok => { resolve = ok })
  return { promise, resolve }
}

test('F04：非法增量与忽略有效建议都不修改表单值', async t => {
  const h = await createFormHarness(t)
  await h.capture('msg-f04')
  const before = cloneJson(h.adapter.store.values)
  const invalid = await h.toolCall('form_propose', {
    changes: [{ op: 'remove', path: '/optionalText' }],
  }, 'msg-f04')
  assert.equal(invalid.status, 'error')
  assert.match(invalid.message, /目标不存在|不存在/)
  assert.deepEqual(h.adapter.store.values, before)
  assert.equal(h.adapter.stats.writes, 0)

  const valid = await h.toolCall('form_propose', { changes: { note: '有效建议' } }, 'msg-f04')
  assert.equal(valid.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  const legacyDraft = await h.toolCall('form_propose', { draft: { note: '旧参数' } }, 'msg-f04')
  assert.equal(legacyDraft.status, 'error')
  assert.match(legacyDraft.message, /draft/)
  assert.equal((await h.current())?.editing?.proposal?.proposalId, view.proposalId)
  const extraArg = await h.toolCall('form_propose', { changes: { note: '建议' }, extra: true }, 'msg-f04')
  assert.equal(extraArg.status, 'error')
  assert.match(extraArg.message, /changes/)
  const dismissed = await h.request('dismiss', { proposalId: view.proposalId })
  assert.equal(dismissed.state, 'dismissed')
  assert.deepEqual(h.adapter.store.values, before)
  assert.equal(h.adapter.stats.applies, 0)
  assert.equal(h.adapter.stats.writes, 0)
  assert.equal((await h.current())?.editing?.proposal, undefined)
})

test('F05：等待建议期间手改无关字段，采用时只更新确认过的路径', async t => {
  let hold = false
  let started = false
  const gate = deferred()
  const h = await createFormHarness(t, {
    adapter: {
      async beforeValidate() {
        if (!hold) return
        started = true
        await gate.promise
      },
    },
  })
  await h.capture('msg-f05')
  hold = true
  const pending = h.toolCall('form_propose', { changes: { note: '采用后的备注' } }, 'msg-f05')
  await waitFor(() => started, '建议进入校验')
  h.adapter.patchValues({ title: '等待期间改的标题', profile: { name: '等待期间改名', email: 'zhang@example.com', secret: 'PROFILE-SECRET' } })
  gate.resolve()
  const proposed = await pending
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.deepEqual(view.conflicts, [])
  assert.deepEqual(view.items.map(item => item.path), ['/note'])

  const applied = await h.request('apply', { proposalId: view.proposalId })
  assert.equal(applied.state, 'applied')
  assert.deepEqual(applied.paths, ['/note'])
  assert.equal(h.adapter.store.values.note, '采用后的备注')
  assert.equal(h.adapter.store.values.title, '等待期间改的标题')
  assert.equal((h.adapter.store.values.profile as any).name, '等待期间改名')
  assert.equal(h.adapter.stats.writes, 1)
})

test('F06：生成期间手改同一字段，建议展示冲突且不覆盖', async t => {
  let hold = false
  let started = false
  const gate = deferred()
  const h = await createFormHarness(t, {
    adapter: {
      async beforeValidate() {
        if (!hold) return
        started = true
        await gate.promise
      },
    },
  })
  await h.capture('msg-generating')
  hold = true
  const pending = h.toolCall('form_propose', { changes: { note: '模型建议' } }, 'msg-generating')
  await waitFor(() => started, '生成期间进入校验')
  h.adapter.patchValues({ note: '生成期间手改' })
  gate.resolve()
  const proposed = await pending
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.deepEqual(view.conflicts, ['/note'])
  assert.deepEqual(view.items.find(item => item.path === '/note'), {
    path: '/note',
    original: { path: '/note', exists: true, value: '原始备注' },
    current: { path: '/note', exists: true, value: '生成期间手改' },
    proposed: { path: '/note', exists: true, value: '模型建议' },
    state: 'conflict',
    reason: '当前内容与读取时、建议值均不同',
  })
  const blocked = await h.request('apply', { proposalId: view.proposalId })
  assert.equal(blocked.state, 'conflict')
  assert.equal(h.adapter.store.values.note, '生成期间手改')
  assert.equal(h.adapter.stats.writes, 0)
})

test('F06：建议展示后手改同一字段，未决定前不写入，保留当前可清掉建议', async t => {
  const h = await createFormHarness(t)
  await h.capture('msg-shown')
  const proposed = await h.toolCall('form_propose', { changes: { note: '模型建议' } }, 'msg-shown')
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  h.adapter.patchValues({ note: '展示后手改' })
  const blocked = await h.request('apply', { proposalId: view.proposalId })
  assert.equal(blocked.state, 'conflict')
  assert.ok(blocked.reviewId)
  assert.equal(h.adapter.store.values.note, '展示后手改')
  assert.equal(h.adapter.stats.writes, 0)
  const kept = await h.request('apply', {
    proposalId: view.proposalId, decision: 'keep-current', reviewId: blocked.reviewId,
  })
  assert.equal(kept.state, 'unchanged')
  assert.equal(kept.kept, true)
  assert.equal(h.adapter.store.values.note, '展示后手改')
  assert.equal((await h.current())?.editing?.proposal, undefined)
})

test('F06：异步校验期间手改同一字段，最终写入前重新核对并返回冲突', async t => {
  let hold = false
  let started = false
  const gate = deferred()
  const h = await createFormHarness(t, {
    adapter: {
      async beforeValidate() {
        if (!hold) return
        started = true
        await gate.promise
      },
    },
  })
  await h.capture('msg-validating')
  const proposed = await h.toolCall('form_propose', { changes: { note: '模型建议' } }, 'msg-validating')
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)

  hold = true
  const applying = h.request('apply', { proposalId: view.proposalId })
  await waitFor(() => started, '采用时进入异步校验')
  h.adapter.patchValues({ note: '校验期间手改' })
  gate.resolve()
  const result = await applying
  assert.equal(result.state, 'conflict')
  assert.deepEqual(result.paths ?? result.conflicts, ['/note'])
  assert.equal(h.adapter.store.values.note, '校验期间手改')
  assert.equal(h.adapter.stats.writes, 0)
  assert.equal(h.adapter.stats.conflicts, 1)
  assert.ok(result.reviewId)
  assert.deepEqual(result.conflicts, ['/note'])
  const reviewed = await h.request('apply', {
    proposalId: view.proposalId, decision: 'use-proposal', reviewId: result.reviewId,
  })
  assert.equal(reviewed.state, 'applied')
  assert.equal(h.adapter.store.values.note, '模型建议')
  assert.equal(h.adapter.stats.writes, 1)
})

test('F10：同 requestId 的并发数组插入只执行一次，迟到回执不覆盖后续输入', async t => {
  const h = await createFormHarness(t)
  await h.capture('msg-f10')
  const proposed = await h.toolCall('form_propose', {
    changes: [{ op: 'add', path: '/tags/2', value: 'blue' }],
  }, 'msg-f10')
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  const body = { proposalId: view.proposalId, requestId: 'array-insert-once' }
  const results = await Promise.all([h.request('apply', body), h.request('apply', body)])
  assert.deepEqual(results.map(result => result.state), ['applied', 'applied'])
  assert.deepEqual(h.adapter.store.values.tags, ['red', 'green', 'blue'])
  assert.equal(h.adapter.stats.applies, 1)
  assert.equal(h.adapter.stats.writes, 1)

  h.adapter.patchValues({ tags: ['red', 'green', 'blue', 'yellow'], note: '采用后继续手填' })
  const late = await h.request('apply', body)
  assert.equal(late.state, 'applied')
  assert.deepEqual(h.adapter.store.values.tags, ['red', 'green', 'blue', 'yellow'])
  assert.equal(h.adapter.store.values.note, '采用后继续手填')
  assert.equal(h.adapter.stats.applies, 1)
  assert.equal(h.adapter.stats.writes, 1)
})

test('F10：同 requestId 不同内容拒绝重放，真实工单适配器保留无关选择', async () => {
  const store = createTicketEditorStore({ note: '待核实', decision: 'rejected' })
  let notified = 0
  const adapter = createTicketFormAdapter(store, {
    bindingId: () => 'binding-ticket',
    notify() { notified += 1 },
  })
  const changes = { note: '请核对新抬头' }
  const expected = [{ path: '/note', exists: true as const, value: '待核实' }]
  assert.equal((await adapter.validate({ decision: 'accepted' })).valid, false)
  assert.equal((await adapter.validate(changes)).valid, true)
  const first = await adapter.applyChanges({
    bindingId: 'binding-ticket', requestId: 'ticket-note-1', changes, expected,
  })
  assert.deepEqual(first, { state: 'applied', paths: ['/note'] })
  assert.deepEqual(adapter.describe(), TICKET_DESCRIPTOR)
  assert.deepEqual(ticketFormFields.map(field => field.name), ['note', 'decision'])
  assert.equal(store.note, '请核对新抬头')
  assert.equal(store.decision, 'rejected')
  assert.equal(notified, 1)

  const repeated = await adapter.applyChanges({
    bindingId: 'binding-ticket', requestId: 'ticket-note-1', changes, expected,
  })
  assert.deepEqual(repeated, first)
  assert.equal(notified, 1)
  const changed = await adapter.applyChanges({
    bindingId: 'binding-ticket', requestId: 'ticket-note-1',
    changes: { note: '不同内容' }, expected,
  })
  assert.equal(changed.state, 'rejected')
  assert.equal((await adapter.applyChanges({
    bindingId: 'other-binding', requestId: 'ticket-note-1', changes, expected,
  })).state, 'stale')

  store.note = '采用后手填'
  const lateRetry = await adapter.applyChanges({
    bindingId: 'binding-ticket', requestId: 'ticket-note-1', changes, expected,
  })
  assert.deepEqual(lateRetry, first)
  assert.equal(store.note, '采用后手填')
  assert.equal(store.decision, 'rejected')
  assert.equal(notified, 1)
})

test('F10：写入后响应丢失，同 requestId 重试核实且不重复插入数组元素', async t => {
  const gate = deferred()
  let hold = true
  const h = await createFormHarness(t, {
    formTimeoutMs: 60,
    adapter: {
      async afterWrite() {
        if (!hold) return
        hold = false
        await gate.promise
      },
    },
  })
  await h.capture('msg-lost-response')
  const proposed = await h.toolCall('form_propose', {
    changes: [{ op: 'add', path: '/tags/2', value: 'blue' }],
  }, 'msg-lost-response')
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  const body = { proposalId: view.proposalId, requestId: 'lost-after-write' }
  const uncertain = await h.request('apply', body)
  assert.equal(uncertain.state, 'rejected')
  assert.equal(uncertain.uncertain, true)
  assert.deepEqual(h.adapter.store.values.tags, ['red', 'green', 'blue'])
  assert.equal(h.adapter.stats.writes, 1)

  const different = await h.request('apply', { ...body, decision: 'use-proposal' })
  assert.equal(different.state, 'rejected')
  assert.match(different.issues[0].message, /同一请求编号/)

  h.adapter.patchValues([{ op: 'add', path: '/tags/-', value: 'yellow' }])
  const applied = await h.request('apply', body)
  assert.equal(applied.state, 'applied')
  assert.deepEqual(applied.paths, ['/tags'])
  assert.deepEqual(h.adapter.store.values.tags, ['red', 'green', 'blue', 'yellow'])
  assert.equal(h.adapter.stats.writes, 1)
  assert.equal((await h.current())?.editing?.proposal, undefined)
  gate.resolve()
  await new Promise(resolve => setTimeout(resolve, 10))
})

test('F09/F10：旧绑定的未知结果重试不会在新实例上重放', async t => {
  const gate = deferred()
  let listener: ((event: any) => void) | undefined
  const h = await createFormHarness(t, {
    formTimeoutMs: 40,
    subscribe(next) {
      listener = next
      return () => { if (listener === next) listener = undefined }
    },
    adapter: {
      afterWrite() {
        return gate.promise
      },
    },
  })
  await h.capture('msg-old-binding')
  const proposed = await h.toolCall('form_propose', {
    changes: [{ op: 'add', path: '/tags/2', value: 'blue' }],
  }, 'msg-old-binding')
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  const oldBinding = h.mount.bindingId!
  const body = { proposalId: view.proposalId, requestId: 'lost-before-reset' }
  const uncertain = await h.request('apply', body)
  assert.equal(uncertain.uncertain, true)
  assert.deepEqual(h.adapter.store.values.tags, ['red', 'green', 'blue'])
  assert.equal(h.adapter.stats.writes, 1)

  assert.ok(listener)
  listener({ bindingId: oldBinding, type: 'reset' })
  await waitFor(async () =>
    h.mount.bindingId !== oldBinding && (await h.current())?.editing?.ready === true, '重置后的新绑定就绪')

  await assert.rejects(
    formRequest('forms/apply', h.sessionId, {
      bindingId: oldBinding,
      connectionId: h.client.connectionId,
      ...body,
    }, { prefix: h.url + '/agentic' }),
    /失效|绑定|建议/,
  )
  await assert.rejects(
    h.request('apply', body),
    /失效|绑定|建议/,
  )
  assert.equal(h.adapter.stats.applies, 1)
  assert.equal(h.adapter.stats.writes, 1)
  assert.deepEqual(h.adapter.store.values.tags, ['red', 'green', 'blue'])
  gate.resolve()
  await new Promise(resolve => setTimeout(resolve, 10))
})

test('确认请求编号只在明确释放后更换', () => {
  let next = 0
  const ids = createApplyRequestIds(() => 'id-' + (++next))
  const first = ids.forRequest('proposal\u0000apply\u0000')
  assert.equal(ids.forRequest('proposal\u0000apply\u0000'), first)
  assert.equal(ids.forRequest('proposal\u0000use-proposal\u0000review'), 'id-2')
  ids.complete('proposal\u0000apply\u0000')
  assert.equal(ids.forRequest('proposal\u0000apply\u0000'), 'id-3')
})

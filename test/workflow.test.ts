import assert from 'node:assert/strict'
import test from 'node:test'
import { CODES, createTaskDriver } from '../src/index.ts'
import { createMockTickets } from '../workspace/mock-tickets.ts'
import { createTicketsCapability } from '../capabilities/tickets/capability.ts'
import { app, legacyApp, first, second, form, stamp, note, confirmable, triage, open } from './support/runtime.ts'
import { formRequest } from '../src/form/browser.ts'
import type { FormEvent } from '../src/form/types.ts'
import { connectBrowserForm, createFormHarness, createTicketFormHarness, waitFor } from './support/form.ts'
import { createTicketEditorStore, createTicketFormAdapter } from '../capabilities/tickets/form.client.ts'

test('任务 A、B 的入口和会话按作用域隔离，返回 A 保留草稿并重取授权', async t => {
  const a = legacyApp(t)
  const A = await a.task(first)
  await A.ws.edit(await stamp(A.ws), { note: 'A 的草稿', decision: 'rejected' })
  const B = await a.task(second)
  assert.notEqual(A.ref.sessionId, B.ref.sessionId)
  assert.deepEqual((await form(B.ws)).draft, {})
  const again = await a.task(first)
  assert.deepEqual(again.ref, A.ref)
  assert.deepEqual((await form(again.ws)).draft, { note: 'A 的草稿', decision: 'rejected' })
  assert.equal((await again.ws.current())?.target.params.id, 'T-1001')
  const prompt = a.host.renderPrompt(A.ref.sessionId)
  assert.match(prompt, /发票抬头/)
  assert.match(prompt, /ticket-diagnosis/)
  assert.doesNotMatch(prompt, /greet_ui_files|entryRef|targetRef/)
  assert.equal((await A.agent.invoke({ toolId: 'weather_query', args: {} })).state, 'rejected')
})

test('并发选中收敛为一条默认会话，两个待办各有一条', async t => {
  const a = app(t)
  const refs = await Promise.all(Array.from({ length: 12 }, (_, i) => a.task(i % 2 ? first : second)))
  assert.equal(a.host.inspect.sessions.size, 2)
  for (const [i, { ref }] of refs.entries()) assert.deepEqual(ref, refs[i % 2].ref)
})

test('入口只允许业务服务决定，普通参数和另一张工单都不能替换', async t => {
  const { ws, agent } = await legacyApp(t).task()
  for (const args of [{ ticketId: 'T-1002' }, { entryRef: 'guess' }, { ticketId: 'T-1002', draft: { note: 'x' } }]) {
    assert.equal((await agent.invoke({ toolId: 'ticket_open', args })).state, 'rejected')
  }
  assert.equal((await ws.current())!.target.params.id, 'T-1001')
  assert.equal((await agent.invoke({ toolId: 'ticket_open', args: { draft: { note: '建议' } } })).state, 'proposed')
  assert.deepEqual((await form(ws)).draft, {})
})

test('迁移表单在打开前、打开后都拒绝旧 draft 参数与旧建议接口', async t => {
  const a = app(t)
  const { ref, ws, agent } = await a.free()
  const specs = a.runtime.toolSpecs(ref.sessionId)
  assert.ok(specs.some(spec => spec.name === 'form_get_values'))
  assert.ok(specs.some(spec => spec.name === 'form_propose'))
  assert.equal(Object.hasOwn(specs.find(spec => spec.name === 'ticket_open')!.parameters.properties, 'draft'), false)
  const rejected = await agent.invoke({ toolId: 'ticket_open', args: { ...open.args, draft: { note: '建议' } } })
  assert.equal(rejected.state, 'rejected')
  assert.equal(rejected.code, CODES.staleWorkspace)
  assert.match(rejected.reason, /form_propose/)
  assert.equal(await ws.current(), null)

  assert.equal((await agent.invoke(open)).state, 'dispatched')
  const initial = await stamp(ws)
  await assert.rejects(agent.propose(initial.generation, initial.draftVersion, { note: '助手建议' }), {
    code: CODES.staleWorkspace,
  })
  await assert.rejects(ws.edit(initial, { note: '人工填写' }), { code: CODES.staleWorkspace })
  const boundRejected = await agent.invoke({ toolId: 'ticket_open', args: { draft: { note: '建议' } } })
  assert.equal(boundRejected.state, 'rejected')
  assert.equal(boundRejected.code, CODES.staleWorkspace)
  assert.deepEqual((await form(ws)).draft, {})
})

test('待办入口无效、无路由或已办结时拒绝进入，空列表结束连续办理', async t => {
  const a = app(t)
  const service = a.domain.tasks
  const driver = createTaskDriver(service, a.runtime)
  await assert.rejects(driver.openTask(first), { code: CODES.taskBlocked })
  assert.equal(await driver.openNext(), null)
  const [ticketOpen] = createTicketsCapability(createMockTickets('test')).tools
  const route = {
    taskType: 'ticket.triage', tool: ticketOpen, mapInput: () => ({}), getProfile: () => a.profile,
  }
  driver.register(route)
  assert.throws(() => driver.register(route), { code: CODES.badPlugin })
  const detail = await service.detail(first)
  for (const patch of [{ entryRef: '' }, { id: 'other' }, { state: 'blocked' }, { state: 'completed' }] as const) {
    service.detail = async () => ({ ...detail, ...patch })
    await assert.rejects(driver.openTask(first), { code: CODES.taskBlocked })
  }
  assert.equal(a.host.inspect.sessions.size, 0)
})

test('Agent 只能提议白名单字段，采用、忽略及编辑使旧建议失效', async t => {
  const { ws, agent } = await legacyApp(t).task()
  const initial = await stamp(ws)
  for (const patch of [{ decision: 'accepted' }, { id: 'T-1001' }, { note: '' }, {}]) {
    await assert.rejects(agent.propose(initial.generation, initial.draftVersion, patch))
  }
  const propose = () => agent.propose(initial.generation, initial.draftVersion, { note: '助手建议' })
  const id = await propose()
  await ws.settle(id, 'dismissed')
  assert.deepEqual((await form(ws)).draft, {})
  await assert.rejects(ws.settle(id, 'accepted'), { code: CODES.staleWorkspace })
  const secondId = await propose()
  await ws.edit(initial, { note: '人工填写' })
  await assert.rejects(ws.settle(secondId, 'accepted'), { code: CODES.staleWorkspace })
  await assert.rejects(propose(), { code: CODES.staleWorkspace })
  assert.deepEqual((await form(ws)).draft, { note: '人工填写' })
})

test('不同动作使用各自的字段清单及必填校验，额外字段不进入执行器', async t => {
  const { ws } = await app(t).task()
  const original = await stamp(ws)
  for (const fields of [{}, { decision: 'wrong' }, { note: '缺少决策' }, { decision: 'accepted', targetRef: 'fake' }]) {
    await assert.rejects(ws.submit({ ...original, ...triage, fields }), { code: CODES.badMaterial })
  }
  await assert.rejects(ws.submit({ ...original, ...note, fields: triage.fields }), { code: CODES.badMaterial })
  await assert.rejects(ws.submit({ ...original, ...note, actionId: 'unknown' }), { code: CODES.actionNotOffered })
  assert.deepEqual((await ws.current())?.target.params.notes, [])
})

test('并发重复提交只写入一次，换材料不能重用提交编号', async t => {
  const a = app(t)
  const { ws } = await a.direct()
  const request = { ...await stamp(ws), ...note }
  const [first, second] = await Promise.all([ws.submit(request), ws.submit(request)])
  assert.equal(first.state, 'committed')
  assert.deepEqual(second, first)
  assert.equal(a.events.filter(e => e.kind === 'committed').length, 1)
  assert.deepEqual((await ws.current())?.target.params.notes, [note.fields.note])
  await assert.rejects(ws.submit({ ...request, fields: { note: '不同内容' } }), { code: CODES.staleWorkspace })
})

for (const cause of ['编辑','过期','重新进入','业务版本变化','其他会话确认'] as const) {
  test('一次性确认失效条件 · ' + cause, async t => {
    const a = legacyApp(t)
    const { ws } = await a.task()
    const id = await confirmable(ws)
    if (cause === '编辑') await ws.edit(await stamp(ws), { note: '调整' })
    if (cause === '过期') a.advance(60_001)
    if (cause === '重新进入') await a.task()
    if (cause === '业务版本变化') {
      const other = await a.direct()
      await other.ws.submit({ ...await stamp(other.ws), ...note })
    }
    const target = cause === '其他会话确认' ? (await a.task(second)).ws : ws
    await assert.rejects(target.confirm(id), (err: any) => [CODES.confirmationInvalid, CODES.staleWorkspace].includes(err.code))
    assert.equal((await a.domain.tasks.detail(first)).state, 'pending')
  })
}

test('确认只继续同一提交，回执可以查询但确认句柄不能重放', async t => {
  const a = app(t)
  const { ws } = await a.task()
  const request = { ...await stamp(ws), ...triage }
  const id = await confirmable(ws)
  const result = await ws.confirm(id)
  assert.equal(result.state, 'committed')
  assert.deepEqual(await ws.submit(request), result)
  await assert.rejects(ws.confirm(id), { code: CODES.confirmationInvalid })
  assert.equal((await a.domain.tasks.detail(first)).state, 'completed')
})

test('宿主按动作收窄权限，确认前撤权同样生效', async t => {
  let actions = ['triage', 'addNote']
  const a = legacyApp(t, { policyFor: () => ({ tools: 'all', actions }) })
  const { ws } = await a.task()
  await ws.edit(await stamp(ws), { note: '保留', decision: 'accepted' })
  const id = await confirmable(ws)
  actions = ['addNote']
  await assert.rejects(ws.confirm(id), { code: CODES.staleWorkspace })
  assert.deepEqual((await form(ws)).writable, ['note'])
  assert.deepEqual((await form(ws)).draft, { note: '保留' })
  assert.equal((await a.domain.tasks.detail(first)).state, 'pending')
})

test('业务端收回备注编辑权后旧确认失效，待办仍可单独提交分诊结论', async t => {
  const { task, domain } = app(t)
  const { ws } = await task()
  const id = await confirmable(ws)
  const read = domain.tickets.read
  domain.tickets.read = async (...args) => {
    const { data, binding } = await read(...args)
    const offers = binding.offers.filter(offer => offer.actionId === 'triage')
      .map(offer => ({ ...offer, writable: ['decision'] }))
    return { data, binding: { ...binding, offers } }
  }
  await assert.rejects(ws.confirm(id), { code: CODES.staleWorkspace })
  assert.equal((await domain.tasks.detail(first)).state, 'pending')
  assert.deepEqual((await form(ws)).writable, ['decision'])
  const request = { ...await stamp(ws), ...triage, submissionId: 'retry-note' }
  await assert.rejects(ws.submit(request), { code: CODES.badMaterial })
  const pending = await ws.submit({ ...request, fields: { decision: 'accepted' }, submissionId: 'decision-only' })
  assert.equal(pending.state, 'pending')
  assert.equal((await ws.confirm(pending.confirmationId)).state, 'committed')
  assert.deepEqual((await ws.current())?.target.params.notes, [])
})

test('有草稿时不能用另一工单替换，显式放弃后才可切换', async t => {
  const { agent, ws } = await legacyApp(t).direct()
  const original = await stamp(ws)
  await ws.edit(original, { note: '暂存' })
  const other = { ...open, args: { ticketId: 'T-1002' } }
  assert.equal((await agent.invoke(other)).state, 'rejected')
  await assert.rejects(ws.discard(original), { code: CODES.staleWorkspace })
  await ws.discard(await stamp(ws))
  assert.equal(await ws.current(), null)
  assert.equal((await agent.invoke(other)).state, 'dispatched')
  await assert.rejects(ws.submit({ ...original, ...note }), { code: CODES.staleWorkspace })
})

test('工具的建议在排队时发生人工编辑，拒绝迟到建议', async t => {
  const { ws, agent } = await legacyApp(t).direct()
  const editing = ws.edit(await stamp(ws), { note: '人工' })
  const late = agent.invoke({ ...open, args: { ...open.args, draft: { note: '迟到' } } })
  await editing
  const result = await late
  assert.equal(result.state, 'rejected')
  assert.equal(result.code, CODES.staleWorkspace)
  assert.deepEqual((await form(ws)).draft, { note: '人工' })
})

test('同一提交在等待确认时重试，返回原句柄', async t => {
  const { ws } = await app(t).task()
  const request = { ...await stamp(ws), ...triage }
  const preview = await ws.submit(request)
  assert.equal(preview.state, 'pending')
  assert.deepEqual(await ws.submit(request), preview)
  assert.equal((await ws.confirm(preview.confirmationId)).state, 'committed')
})

test('绑定任务时可明确提供与入口一致的工单编号，保留已保存草稿', async t => {
  const { ws, agent } = await legacyApp(t).task()
  await ws.edit(await stamp(ws), { note: '保留' })
  assert.equal((await agent.invoke(open)).state, 'dispatched')
  const page = await form(ws)
  assert.deepEqual(page.draft, { note: '保留' })
  assert.deepEqual(page.actions.map(a => a.actionId), ['addNote', 'triage'])
})

test('业务端刷新失败不能吞掉已成功的回执或导致重复写入', async t => {
  const a = app(t)
  const { ws } = await a.direct()
  const request = { ...await stamp(ws), ...note }
  const tool = a.domain.applications.flatMap(app => app.capabilities).find(p => p.id === 'tickets')!.tools[0]
  const original = tool.resolver.resolve
  let calls = 0
  tool.resolver.resolve = async (input, ctx) => {
    if (++calls > 1) throw new Error('刷新失败')
    return original(input, ctx)
  }
  const receipt = await ws.submit(request)
  assert.equal(receipt.state, 'committed')
  assert.equal(await ws.current(), null)
  assert.deepEqual(await ws.submit(request), receipt)
  assert.equal(a.events.filter(item => item.kind === 'committed').length, 1)
})

test('主题入口重读被拒后，原会话不能降级为普通办理入口', async t => {
  const a = app(t)
  const { ws, agent } = await a.task()
  const { resolver } = a.domain.applications.flatMap(app => app.capabilities).find(p => p.id === 'tickets')!.tools[0]
  const original = resolver.resolve
  resolver.resolve = (input, ctx) => {
    if (ctx.entryRef) throw new Error('撤权')
    return original(input, ctx)
  }
  await assert.rejects(a.task(), /撤权/)
  assert.equal(await ws.current(), null)
  assert.equal((await agent.invoke(open)).state, 'rejected')
})

test('无绑定的业务表单只能展示，既不接受建议也不能提交', async t => {
  const a = legacyApp(t)
  const tool = a.domain.applications.flatMap(app => app.capabilities).find(p => p.id === 'tickets')!.tools[0]
  const original = tool.resolver.resolve
  tool.resolver.resolve = async (input, ctx) => ({ data: (await original(input, ctx)).data })
  const { ws, agent } = await a.direct()
  assert.deepEqual((await form(ws)).actions, [])
  const snapshot = await stamp(ws)
  await assert.rejects(ws.submit({ ...snapshot, ...note }))
  await assert.rejects(agent.propose(snapshot.generation, snapshot.draftVersion, { note: 'x' }))
})

test('业务端发放的凭据不能换人、换材料或跨入口使用', async () => {
  const { tickets, tasks } = createMockTickets('alice')
  const { entryRef } = await tasks.detail(first)
  const { binding } = await tickets.read(undefined, { actorId: 'alice', entryRef })
  const scope = { actorId: 'alice', targetRef: binding.targetRef, expectedRevision: binding.revision,
    submissionId: 'one', actionId: 'triage' }
  const input = { decision: 'accepted' } as const
  const preview = await tickets.write(input, scope)
  assert.equal(preview.state, 'pending')
  const confirmed = { ...scope, credential: preview.credential }
  assert.equal((await tickets.write(input, { ...confirmed, actorId: 'bob' })).state, 'rejected')
  const direct = await tickets.read('T-1001', { actorId: 'alice' })
  assert.equal((await tickets.write(input, { ...confirmed, targetRef: direct.binding.targetRef })).state, 'rejected')
  assert.equal((await tickets.write({ decision: 'rejected' }, confirmed)).state, 'rejected')
  assert.equal((await tickets.write(input, confirmed)).state, 'rejected')
  assert.equal((await tasks.detail(first)).state, 'pending')
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(ok => { resolve = ok })
  return { promise, resolve }
}

test('F09：重置更换绑定并作废旧建议、旧请求与在途回执，关闭后明确失败', async t => {
  let listener: ((event: FormEvent) => void) | undefined
  let holdRead = false
  let readStarted = false
  const gate = deferred()
  const h = await createFormHarness(t, {
    subscribe(next) {
      listener = next
      return () => { if (listener === next) listener = undefined }
    },
    adapter: {
      beforeRead() {
        if (!holdRead) return
        readStarted = true
        return gate.promise
      },
    },
  })
  await h.capture('msg-reset')
  const proposed = await h.toolCall('form_propose', { changes: { note: '旧绑定建议' } }, 'msg-reset')
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  const oldBindingId = h.mount.bindingId!
  assert.ok(oldBindingId)
  assert.ok(listener, '挂载时应注册重置订阅')

  holdRead = true
  const oldRead = assert.rejects(
    h.runtime.agentFor(h.ref).getValues(),
    (error: any) => [CODES.formUnavailable, CODES.staleWorkspace].includes(error.code),
  )
  await waitFor(() => readStarted, '旧绑定的读取进入等待')
  listener({ bindingId: oldBindingId, type: 'reset' })
  await waitFor(async () => {
    const current = await h.current()
    return h.mount.bindingId !== oldBindingId && current?.editing?.ready === true &&
      current.editing.bindingId === h.mount.bindingId && current.editing.proposal === undefined
  }, '重置后新绑定就绪')
  await oldRead
  gate.resolve()
  await assert.rejects(
    formRequest('forms/apply', h.sessionId, {
      bindingId: oldBindingId,
      connectionId: h.client.connectionId,
      proposalId: view.proposalId,
    }, { prefix: h.url + '/agentic' }),
    /失效|绑定|建议/,
  )
  const fresh = await h.runtime.agentFor(h.ref).getValues()
  assert.equal(fresh.note, h.adapter.store.values.note)
  assert.equal(h.adapter.store.values.note, '原始备注')

  listener({ bindingId: h.mount.bindingId!, type: 'dispose' })
  await waitFor(async () => (await h.current())?.editing?.ready === false, '关闭后解除绑定')
  assert.equal(await h.client.capture('after-dispose'), null)
  await assert.rejects(h.runtime.agentFor(h.ref).getValues(), (error: any) =>
    [CODES.formUnavailable, CODES.staleWorkspace].includes(error.code))
})

test('F09：重开同一对象产生新实例，旧建议不能继续读取或写入', async t => {
  const h = await createTicketFormHarness(t)
  h.store.note = '待核实'
  h.store.decision = 'rejected'
  await h.capture('msg-reopen')
  const proposed = await h.toolCall('form_propose', { changes: { note: '旧实例建议' } }, 'msg-reopen')
  assert.equal(proposed.status, 'ok')
  const before = await h.current()
  assert.ok(before?.editing?.proposal)
  const oldInstance = before.editing.instanceId
  const oldProposal = before.editing.proposal.proposalId
  const reopened = await h.agent.invoke({ toolId: 'ticket_open', args: { ticketId: 'T-1001' } })
  assert.equal(reopened.state, 'dispatched')
  const after = await h.current()
  assert.notEqual(after?.editing?.instanceId, oldInstance)
  assert.equal(after?.editing?.proposal, undefined)
  assert.equal(after?.editing?.ready, false)
  await assert.rejects(h.request('apply', { proposalId: oldProposal }), /失效|绑定|就绪|建议/)
  assert.equal(h.store.note, '待核实')
  assert.equal(h.adapter.describe().id, 'ticket.detail')

  const newEvent = { ...(await h.ws.current()), sessionId: h.sessionId }
  const newStore = createTicketEditorStore({ note: '重新打开', decision: 'accepted' })
  const second = await connectBrowserForm({
    t,
    url: h.url,
    sessionId: h.sessionId,
    initialEvent: newEvent,
    descriptor: h.descriptor,
    ready: async () => (await h.ws.current())?.form?.editing?.ready === true,
    createAdapter: mount => createTicketFormAdapter(newStore, { bindingId: () => mount.bindingId }),
  })
  const captured = await second.client.capture('new-instance')
  assert.ok(captured)
  const current = (await h.ws.current())?.form?.editing
  assert.equal(current?.bindingId, second.mount.bindingId)
  assert.notEqual(current?.instanceId, oldInstance)
  assert.equal(current?.ready, true)
  assert.equal(current?.proposal, undefined)
  assert.equal(newStore.note, '重新打开')
  assert.equal(newStore.decision, 'accepted')
})

test('F09/F13：保存备注部分提交后保留绑定、实例与分诊选择，不办结任务', async t => {
  const h = await createTicketFormHarness(t, { open: 'task' })
  h.store.note = '保存的备注'
  h.store.decision = 'accepted'
  await h.capture('msg-partial')
  const proposed = await h.toolCall('form_propose', { changes: { note: '尚未采用的建议' } }, 'msg-partial')
  assert.equal(proposed.status, 'ok')
  const oldProposal = (await h.current())?.editing?.proposal?.proposalId
  assert.ok(oldProposal)
  const before = await h.current()
  assert.ok(before)
  const submitted = await h.ws.submit({
    generation: before.generation,
    draftVersion: before.draftVersion,
    actionId: 'addNote',
    fields: { note: '保存的备注' },
    submissionId: 'partial-note-1',
  })
  assert.equal(submitted.state, 'committed')
  const after = await h.current()
  assert.equal(after?.editing?.instanceId, before.editing?.instanceId)
  assert.equal(after?.editing?.bindingId, before.editing?.bindingId)
  assert.equal(after?.editing?.ready, true)
  assert.equal(after?.editing?.proposal, undefined)
  assert.equal(h.store.note, '保存的备注')
  assert.equal(h.store.decision, 'accepted')
  const page = await h.ws.current()
  assert.deepEqual(page?.target.params.notes, ['保存的备注'])
  assert.equal(page?.target.params.state, 'pending')
  await assert.rejects(h.request('apply', { proposalId: oldProposal }), /失效|建议/)
  const fresh = await h.runtime.agentFor(h.ref).getValues()
  assert.deepEqual(fresh, { note: '保存的备注', decision: 'accepted' })
})

test('F09：确认前由浏览器重读最新材料，发现变化则旧确认失效并重新提交摘要', async t => {
  const h = await createTicketFormHarness(t, { open: 'task' })
  h.store.note = '旧备注'
  h.store.decision = 'rejected'
  const before = await h.current()
  assert.ok(before)
  const preview = await h.ws.submit({
    generation: before.generation,
    draftVersion: before.draftVersion,
    actionId: 'triage',
    fields: { note: '旧备注', decision: 'rejected' },
    submissionId: 'triage-before-change',
  })
  assert.equal(preview.state, 'pending')
  assert.match(preview.summary, /退回/)

  h.store.note = '新备注'
  h.store.decision = 'accepted'
  const changed = await h.ws.confirm(preview.confirmationId)
  assert.equal(changed.state, 'pending')
  assert.notEqual(changed.confirmationId, preview.confirmationId)
  assert.match(changed.summary, /受理/)
  assert.doesNotMatch(changed.summary, /退回/)
  assert.equal((await h.ws.current())?.target.params.state, 'pending')
  const committed = await h.ws.confirm(changed.confirmationId)
  assert.equal(committed.state, 'committed')
  assert.equal((await h.ws.current())?.target.params.state, 'accepted')
})

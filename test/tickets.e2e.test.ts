import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, PROTOCOL_VERSION } from '../src/index.ts'
import { app, legacyApp, note, triage, first, second, stamp, form, open } from './support/runtime.ts'
import { callJson } from './support/hello.ts'
import { createTicketFormHarness } from './support/form.ts'

test('移除任务层后可以直接查看工单、建议、采用、人工保存备注', async t => {
  const a = legacyApp(t, {}, false)
  const { get, post } = await a.http()
  const { ref: { sessionId: id }, ws } = await a.free()
  assert.equal((await get('/agentic-tasks', id)).status, 404)
  assert.equal(a.host.inspect.stores.size, 0)
  const result = await a.host.callTool('ticket_open', { ...open.args, draft: { note: '建议备注' } }, id)
  assert.equal(result.data.status, 'dispatched')
  assert.equal(result.data.id, 'T-1001')
  assert.equal(result.data.target, undefined)
  const { body } = await get('/agentic/workspace', id)
  assert.deepEqual(body.current.form.actions.map((x: any) => x.actionId), ['addNote'])
  assert.deepEqual(body.current.form.draft, {})
  assert.doesNotMatch(JSON.stringify([body, result, a.events]), /targetRef|entryRef|credential/)
  const proposalId = body.current.form.proposal.proposalId
  assert.equal((await post('/agentic/proposals/settle', id, { proposalId, outcome: 'accepted' })).status, 200)
  const f = await form(ws)
  assert.deepEqual(f.draft, { note: '建议备注' })
  const request = { ...await stamp(ws), ...note, fields: f.draft }
  assert.equal((await post('/agentic/submit', id, { ...request, ...triage })).body.code, CODES.actionNotOffered)
  assert.equal((await post('/agentic/submit', id, request)).body.result.state, 'committed')
  assert.deepEqual((await ws.current())!.target.params.notes, ['建议备注'])
  assert.deepEqual((await form(ws)).draft, {})
})

test('列表与对话使用相同会话，连续办理只在业务端确认办结后前进', async t => {
  const a = app(t)
  const { get, post } = await a.http()
  const { ref } = await a.free()
  const route = '/agentic-tasks'
  const list = await get(route, ref.sessionId)
  assert.deepEqual(list.body.tasks.map((task: any) => task.id),
    [first, second, 'triage-T-1018', 'triage-T-0995', 'triage-T-0984', 'triage-T-0962'])
  const { sessionId: id } = (await post(route, ref.sessionId, { taskId: first })).body
  assert.ok(id)
  await a.navigation!.start(ref.sessionId)
  assert.equal(a.events.at(-1)?.kind, 'session-focus')
  assert.equal(a.events.at(-1)?.nextSessionId, id)
  assert.equal((await get(route, id)).body.continuous, true)
  const ws = a.runtime.workspaceFor({ sessionId: id })
  const advance = async () => (await post(route, id, { advance: true })).body.sessionId
  assert.equal((await post('/agentic/submit', id, { ...await stamp(ws), ...note })).body.result.state, 'committed')
  assert.equal(await advance(), null)
  const { result } = (await post('/agentic/submit', id, { ...await stamp(ws), ...triage })).body
  assert.equal(result.state, 'pending')
  assert.equal(await advance(), null)
  assert.equal(result.credential, undefined)
  const confirm = { confirmationId: result.confirmationId }
  assert.equal((await post('/agentic/confirm', ref.sessionId, confirm)).status, 409)
  assert.equal((await post('/agentic/confirm', id, confirm)).body.result.state, 'committed')
  assert.equal((await post('/agentic/confirm', id, confirm)).body.code, CODES.confirmationInvalid)
  assert.equal(await advance(), (await a.task(second)).ref.sessionId)
  assert.equal(await advance(), null)
  assert.deepEqual((await form(ws)).actions, [])
  await assert.rejects(a.task(first), { code: CODES.taskBlocked })
})

test('单项办理不会自动跳转，连续办理可以停止', async t => {
  const a = app(t)
  const { post, get } = await a.http()
  const { ref, ws } = await a.task()
  const { sessionId } = ref
  const route = '/agentic-tasks'
  assert.equal((await get(route, sessionId)).body.continuous, false)
  assert.equal((await post(route, sessionId, { next: true })).body.sessionId, sessionId)
  await post(route, sessionId, { stop: true })
  const res = await ws.submit({ ...await stamp(ws), ...triage })
  assert.equal(res.state, 'pending')
  await ws.confirm(res.confirmationId)
  assert.equal((await post(route, sessionId, { advance: true })).body.sessionId, null)
  assert.equal(a.host.inspect.sessions.size, 1)
})

test('HTTP 协议版本、方法、路径、畸形与超限请求按契约拒绝', async t => {
  const { url } = await app(t).http()
  const status = await callJson(url, '/agentic/status')
  assert.equal(status.body.protocolVersion, PROTOCOL_VERSION)
  assert.equal(status.body.identity.accountId, 'E1001')
  for (const path of ['tasks','tasks/a/b','unknown','bindings','submit/extra']) {
    assert.equal((await callJson(url, '/agentic/' + path)).status, 404)
  }
  for (const path of ['edit','submit','confirm','back','proposals/settle','discard']) {
    assert.equal((await callJson(url, '/agentic/' + path)).status, 405)
  }
  assert.equal((await callJson(url, '/agentic/status?protocol=3')).status, 409)
  assert.equal((await callJson(url, '/agentic/status', { headers: { 'x-agentic-protocol': '3' } })).status, 409)
  for (const body of ['{', '[]', 'null', 'x'.repeat(65537)]) {
    const r = await fetch(url + '/agentic/submit', { method: 'POST', body })
    assert.equal(r.status, body.length > 65536 ? 413 : 400)
  }
})

test('拒绝未登记会话、纯文字会话和伪造的任务目标', async t => {
  const a = app(t)
  const { get, post } = await a.http()
  const text = await a.runtime.openFree({ ...a.profile, tools: ['weather_query'] })
  for (const id of ['unknown', text.sessionId]) {
    assert.equal((await get('/agentic-tasks', id)).status, 403)
    assert.equal((await post('/agentic-tasks', id, { taskId: first })).status, 403)
  }
  const { agent, ref } = await a.free()
  assert.equal((await agent.invoke({ ...open, args: { entryRef: 'other' } })).state, 'rejected')
  assert.equal((await post('/agentic-tasks', ref.sessionId, { taskId: 'fake' })).status, 404)
})

test('HTTP 栅栏覆盖工作区、读写与导航，拒绝时不打开业务会话', async t => {
  const a = app(t, { fence(_req, res) { res.writeHead(403); res.end(); return true } })
  const { get, post } = await a.http()
  for (const path of ['/agentic/events','/agentic/workspace','/agentic-tasks']) assert.equal((await get(path, 'x')).status, 403)
  for (const path of ['/agentic/submit','/agentic/confirm','/agentic-tasks']) assert.equal((await post(path, 'x')).status, 403)
  assert.equal(a.host.inspect.sessions.size, 0)
})

test('迁移工单按授权读取未提交分诊，采用或忽略建议都不写入业务记录', async t => {
  const h = await createTicketFormHarness(t, {
    open: 'task', initial: { note: '待核实', decision: 'rejected' },
  })
  const readTicket = async () => (await h.domain.tickets.read('T-1001', { actorId: 'E1001' })).data
  const before = await readTicket()
  await h.capture('msg-ticket-read')
  const values = await h.toolCall('form_get_values', {}, 'msg-ticket-read')
  assert.equal(values.status, 'ok')
  assert.deepEqual(values.data, { note: '待核实', decision: 'rejected' })

  const dismissedProposal = await h.toolCall('form_propose', { changes: { note: '请核对新抬头' } }, 'msg-ticket-read')
  assert.equal(dismissedProposal.status, 'ok')
  const dismissView = (await h.current())?.editing?.proposal
  assert.ok(dismissView)
  assert.equal((await h.request('dismiss', { proposalId: dismissView.proposalId })).state, 'dismissed')
  assert.deepEqual(await readTicket(), before)
  assert.equal(h.store.note, '待核实')
  assert.equal(h.store.decision, 'rejected')

  const appliedProposal = await h.toolCall('form_propose', { changes: { note: '请核对新抬头' } }, 'msg-ticket-read')
  assert.equal(appliedProposal.status, 'ok')
  const applyView = (await h.current())?.editing?.proposal
  assert.ok(applyView)
  const applied = await h.request('apply', { proposalId: applyView.proposalId })
  assert.equal(applied.state, 'applied')
  assert.deepEqual(applied.paths, ['/note'])
  assert.equal(h.store.note, '请核对新抬头')
  assert.equal(h.store.decision, 'rejected')
  assert.deepEqual(await readTicket(), before, '采用建议不触发业务写入')
  const reread = await h.toolCall('form_get_values', {}, 'msg-ticket-read')
  assert.deepEqual(reread.data, { note: '请核对新抬头', decision: 'rejected' })
})

test('迁移工单保存备注只写业务备注，保留未提交分诊且不办结任务', async t => {
  const h = await createTicketFormHarness(t, {
    open: 'task', initial: { note: '待核实', decision: 'accepted' },
  })
  const initial = await h.domain.tickets.read('T-1001', { actorId: 'E1001' })
  await h.capture('msg-ticket-partial')
  const proposed = await h.toolCall('form_propose', { changes: { note: '尚未采用' } }, 'msg-ticket-partial')
  assert.equal(proposed.status, 'ok')
  const page = await h.current()
  assert.ok(page)
  const submitted = await h.ws.submit({
    generation: page.generation, draftVersion: page.draftVersion,
    actionId: 'addNote', fields: { note: '待核实' }, submissionId: 'ticket-note-only',
  })
  assert.equal(submitted.state, 'committed')
  const detail = await h.domain.tasks.detail('triage-T-1001')
  const ticketRead = await h.domain.tickets.read('T-1001', { actorId: 'E1001' })
  const ticket = ticketRead.data
  assert.equal(detail.state, 'pending')
  assert.equal(ticket.state, 'pending')
  assert.equal(Number(ticketRead.binding.revision), Number(initial.binding.revision) + 1)
  assert.deepEqual(ticket.notes, ['待核实'])
  assert.equal(h.store.decision, 'accepted')
  assert.equal(h.store.note, '待核实')
  assert.deepEqual(await h.runtime.agentFor(h.ref).getValues(), { note: '待核实', decision: 'accepted' })
  const after = await h.current()
  assert.equal(after?.editing?.ready, true)
  assert.equal(after?.editing?.proposal, undefined)
})

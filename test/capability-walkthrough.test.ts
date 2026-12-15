import test from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRuntime, createTaskDriver } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { connectFormClient } from '../src/testing/form.ts'
import createWeatherCapability from '../capabilities/weather/capability.ts'
import { fixtureForecast } from '../capabilities/weather/fixture.ts'
import { createTicketsCapability } from '../capabilities/tickets/capability.ts'
import {
  createTicketEditorStore, createTicketFormAdapter, ticketFieldsOf,
} from '../capabilities/tickets/form.client.ts'
import { createMockTickets } from '../workspace/mock-tickets.ts'

const actorId = 'alice'
const ticketId = 'T-1001'
const city = '上海'

async function walkthrough(t: TestContext) {
  const { tasks, tickets } = createMockTickets(actorId)
  const weather = createWeatherCapability({ load: fixtureForecast })
  const support = createTicketsCapability({ tickets })
  const [open] = support.tools
  const [query, forecast] = weather.tools
  const host = createTestHostPort()
  const runtime = createRuntime({
    host, namespace: 'example', identity: async () => ({ accountId: actorId }),
  })
  runtime.install({ id: 'demo', name: '通用示例', capabilities: [weather] })
  runtime.install({ id: 'support', name: '工单服务', skills: ['ticket-common'], capabilities: [support] })
  const dispose = runtime.mount()
  const server = await host.listen()
  t.after(async () => { await server.close(); await dispose() })
  const profile = { tools: [open.id, query.id, forecast.id], context: {}, skills: [] }
  const ref = await runtime.openFree(profile)
  const agent = runtime.agentFor(ref)
  const workspace = runtime.workspaceFor(ref)
  return { t, tasks, tickets, open, query, forecast, host, runtime, server, profile, ref, agent, workspace }
}

async function openTicket(h: Awaited<ReturnType<typeof walkthrough>>) {
  assert.equal((await h.agent.invoke({ toolId: h.open.id, args: { ticketId } })).state, 'dispatched')
  const page = await h.workspace.current()
  assert.ok(page?.form)
  assert.deepEqual(page.form.actions.map(action => action.actionId), ['addNote'])
  const browser = await connectFormClient(h.server.url, h.ref.sessionId)
  h.t.after(browser.close)
  const event = { ...page, sessionId: h.ref.sessionId }
  browser.client.observe(event)
  const mount = browser.client.formMountFor(event)
  assert.ok(mount?.request)
  const store = createTicketEditorStore({ note: '待核实' })
  const adapter = createTicketFormAdapter(store, { bindingId: () => mount.bindingId })
  const unregister = mount.register({ descriptor: adapter.describe(), adapter })
  h.t.after(unregister)
  return { page, browser, mount, store }
}

test('天气查询与天气卡片共用一个 Resolver，只有卡片导航工作区', async t => {
  const h = await walkthrough(t)
  assert.equal((await h.agent.invoke({ toolId: h.query.id, args: { city } })).state, 'answered')
  assert.equal(await h.workspace.current(), null)
  assert.equal((await h.agent.invoke({ toolId: h.forecast.id, args: { city } })).state, 'dispatched')
  const page = await h.workspace.current()
  assert.equal(page?.surface, 'weather.forecast')
  assert.equal(page?.target.params.city, city)
})

test('直接入口读取表单值，采用建议只改输入，保存备注后才写业务', async t => {
  const h = await walkthrough(t)
  const { browser, mount, store } = await openTicket(h)
  const contextRef = 'message-1'
  assert.ok(await browser.client.capture(contextRef))
  const values = await h.host.callTool('form_get_values', {}, h.ref.sessionId, 'read', contextRef)
  assert.deepEqual(values.data, { note: '待核实' })

  const changes = { note: '请核对抬头' }
  const suggestion = await h.host.callTool('form_propose', { changes }, h.ref.sessionId, 'suggest', contextRef)
  assert.equal(suggestion.status, 'ok')
  const proposal = (await h.workspace.current())?.form?.editing?.proposal
  assert.ok(proposal)
  assert.equal(store.note, '待核实', '建议展示后尚未写入输入')
  const applied = await mount.request!('apply', { proposalId: proposal.proposalId })
  assert.equal(applied.state, 'applied')
  assert.equal(store.note, changes.note)
  assert.deepEqual((await h.tickets.read(ticketId, { actorId })).data.notes, [], '采用建议不写业务')

  const form = (await h.workspace.current())!.form!
  const [save] = form.actions
  const receipt = await h.workspace.submit({
    generation: form.generation, draftVersion: form.draftVersion,
    fields: ticketFieldsOf(store, save.writable), actionId: save.actionId, submissionId: 'one',
  })
  assert.equal(receipt.state, 'committed')
  assert.deepEqual((await h.tickets.read(ticketId, { actorId })).data.notes, [changes.note])
})

test('待办入口复用同一张工单，分诊经确认后办结', async t => {
  const h = await walkthrough(t)
  const { browser, mount, store } = await openTicket(h)
  const contextRef = 'message-2'
  assert.ok(await browser.client.capture(contextRef))
  const suggestion = await h.host.callTool('form_propose', { changes: { note: '请核对抬头' } },
    h.ref.sessionId, 'suggest', contextRef)
  assert.equal(suggestion.status, 'ok')
  const proposal = (await h.workspace.current())?.form?.editing?.proposal
  assert.ok(proposal)
  assert.equal((await mount.request!('apply', { proposalId: proposal.proposalId })).state, 'applied')
  assert.equal(store.note, '请核对抬头')

  const direct = (await h.workspace.current())!.form!
  const [save] = direct.actions
  assert.equal((await h.workspace.submit({
    generation: direct.generation, draftVersion: direct.draftVersion,
    fields: ticketFieldsOf(store, save.writable), actionId: save.actionId, submissionId: 'one',
  })).state, 'committed')

  const driver = createTaskDriver(h.tasks, h.runtime)
  driver.register({
    taskType: 'ticket.triage', tool: h.open, mapInput: () => ({}),
    getProfile: task => ({ ...h.profile, context: { title: task.title } }),
  })
  const task = await driver.openNext()
  assert.ok(task)
  assert.notEqual(task.sessionId, h.ref.sessionId)
  const editor = h.runtime.workspaceFor(task)
  const page = await editor.current()
  assert.deepEqual(page?.target.params.notes, ['请核对抬头'], '待办读到已保存的备注')
  const form = page!.form!
  assert.deepEqual(form.actions.map(action => action.actionId), ['addNote', 'triage'])
  const pending = await editor.submit({
    generation: form.generation, draftVersion: form.draftVersion,
    actionId: 'triage', fields: { decision: 'accepted' }, submissionId: 'two',
  })
  assert.equal(pending.state, 'pending')
  assert.equal((await h.tasks.detail(task.scope!.id)).state, 'pending', '确认前不办结')
  assert.equal((await editor.confirm(pending.confirmationId)).state, 'committed')
  assert.equal((await h.tasks.detail(task.scope!.id)).state, 'completed')
})

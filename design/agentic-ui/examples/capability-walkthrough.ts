/** node design/agentic-ui/examples/capability-walkthrough.ts */
import assert from 'node:assert/strict'
import { createRuntime } from '../../../src/runtime.ts'
import { createTaskDriver } from '../../../src/task-driver.ts'
import { createTestHostPort } from '../../../src/testing/host.ts'
import createWeatherCapability from '../../../capabilities/weather/capability.ts'
import { fixtureForecast } from '../../../capabilities/weather/fixture.ts'
import { createTicketsCapability } from '../../../capabilities/tickets/capability.ts'
import { createMockTickets } from '../../../workspace/mock-tickets.ts'

const { tasks, tickets } = createMockTickets('alice')
const weather = createWeatherCapability({ load: fixtureForecast })
const support = createTicketsCapability({ tickets })
const [open] = support.tools
const [query, forecast] = weather.tools
const runtime = createRuntime({
  host: createTestHostPort(), namespace: 'example',
  identity: async () => ({ accountId: 'alice' }),
})
runtime.install({ id: 'demo', name: '通用示例', capabilities: [weather] })
runtime.install({ id: 'support', name: '工单服务', skills: ['ticket-common'], capabilities: [support] })
const dispose = runtime.mount()
try {
  const profile = { tools: [open.id, query.id, forecast.id], context: {}, skills: [] }
  const free = await runtime.openFree(profile)
  const agent = runtime.agentFor(free)
  const workspace = runtime.workspaceFor(free)
  const args = { city: '上海' }
  assert.equal((await agent.invoke({ toolId: query.id, args })).state, 'answered')
  assert.equal(await workspace.current(), null)
  await agent.invoke({ toolId: forecast.id, args })
  assert.equal((await workspace.current())?.surface, 'weather.forecast')
  console.log('天气查询和天气卡片共用同一个 Resolver。')

  await agent.invoke({ toolId: open.id, args: { ticketId: 'T-1001' } })
  const direct = (await workspace.current())!.form!
  assert.deepEqual(direct.actions.map(a => a.actionId), ['addNote'])
  const proposalId = await agent.propose(direct.generation, direct.draftVersion, { note: '请核对抬头' })
  await workspace.settle(proposalId, 'accepted')
  const { generation, draftVersion, draft } = (await workspace.current())!.form!
  const note = await workspace.submit({ generation, draftVersion, fields: draft, actionId: 'addNote', submissionId: 'one' })
  assert.equal(note.state, 'committed')
  console.log('直接入口允许采用建议并提交备注。')

  const driver = createTaskDriver(tasks, runtime)
  driver.register({
    taskType: 'ticket.triage', tool: open, mapInput: () => ({}),
    getProfile: task => ({ ...profile, context: { title: task.title } }),
  })
  const task = await driver.openNext()
  assert.ok(task)
  const editor = runtime.workspaceFor(task)
  const page = await editor.current()
  assert.deepEqual(page?.target.params.notes, ['请核对抬头'])
  const form = page!.form!
  assert.deepEqual(form.actions.map(a => a.actionId), ['addNote', 'triage'])
  const pending = await editor.submit({
    generation: form.generation, draftVersion: form.draftVersion,
    actionId: 'triage', fields: { decision: 'accepted' }, submissionId: 'two',
  })
  assert.equal(pending.state, 'pending')
  assert.equal((await editor.confirm(pending.confirmationId)).state, 'committed')
  assert.equal((await tasks.detail(task.scope!.id)).state, 'completed')
  console.log('待办入口复用同一张表单，分诊经确认后办结。')
} finally { await dispose() }

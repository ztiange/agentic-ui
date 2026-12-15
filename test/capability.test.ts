import test from 'node:test'
import assert from 'node:assert/strict'
import { createRuntime, defineTool, defineCapability, object, string, type Tool, type Capability, type Form } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { createHelloWorldCapability } from '../capabilities/hello-world/capability.ts'
import { createTicketsCapability } from '../capabilities/tickets/capability.ts'
import { createMockTickets } from '../workspace/mock-tickets.ts'

function setup(...capabilities: Capability[]) {
  return createRuntime({ host: createTestHostPort(), namespace: 'demo', applications: [{ id: 'demo', name: 'Demo', capabilities }],
    identity: async () => ({ accountId: 'test' }) })
}
const hello = createHelloWorldCapability()
const tickets = createTicketsCapability(createMockTickets('test'))
const view = hello.tools[0]
const ticket = tickets.tools[0]
const form = ticket.surface as Form
const action = form.actions[0]
const { readable: _readable, suggestible: _suggestible, dependencies: _dependencies, ...legacyForm } = form
const legacyTicket = { ...ticket, surface: legacyForm }

test('Tool 决定读取方式，同一 Surface 可以被两个 Tool 引用', async () => {
  const alternate = defineTool({
    ...view, id: 'alternate',
    resolver: { ...view.resolver, resolve: () => ({ data: { message: '另一来源', opens: 1, at: '2026' } }) },
  })
  const runtime = setup(defineCapability({ id: 'common', tools: [view, alternate] }))
  assert.equal(runtime.surfaces.length, 1)
  const ref = await runtime.openFree({ tools: [view.id, alternate.id], skills: [], context: {} })
  const agent = runtime.agentFor(ref)
  for (const toolId of [view.id, alternate.id]) {
    const result = await agent.invoke({ toolId, args: {} })
    assert.equal(result.state, 'dispatched')
    assert.equal(result.data.message, toolId === view.id ? 'Hello, world' : '另一来源')
  }
})

test('普通文字工具只返回模型投影，保持工作区不变', async () => {
  const output = object({ public: string().required(), internal: string().required() })
  const query = defineTool({
    id: 'query', description: '查询', resolver: { input: object({}), output,
      resolve: () => ({ data: { public: '摘要', internal: '内部字段' } }) },
    toAgent: item => ({ summary: item.public }),
  })
  const runtime = setup(hello, { id: 'data', tools: [query] })
  const ref = await runtime.openFree({ tools: [view.id, query.id], skills: [], context: {} })
  const agent = runtime.agentFor(ref)
  await agent.invoke({ toolId: view.id, args: {} })
  const page = await runtime.workspaceFor(ref).current()
  assert.deepEqual(await agent.invoke({ toolId: 'query', args: {} }), { state: 'answered', data: { summary: '摘要' } })
  assert.deepEqual(await runtime.workspaceFor(ref).current(), page)
})

test('失败安装不改变旧目录，冲突在注册宿主前发现', () => {
  const runtime = setup(hello)
  const before = runtime.toolSpecs()
  assert.throws(() => runtime.install({ id: 'demo', name: 'Demo', capabilities: [hello] }), /重复应用/)
  assert.throws(() => runtime.install({ id: 'other', name: 'Other', capabilities: [hello] }), /重复能力/)
  assert.throws(() => runtime.install({ id: 'other', name: 'Other', capabilities: [] }), /缺少能力/)
  assert.throws(() => runtime.install({ id: 'other', name: 'Other', skills: [' '], capabilities: [tickets] }), /技能无效/)
  assert.throws(() => runtime.install({ id: 'other', name: 'Other', capabilities: [{ id: 'another', tools: [view] }] }), /工具重名/)
  assert.throws(() => runtime.install({ id: 'other', name: 'Other', capabilities: [{ id: 'empty', tools: [] }] }), /缺少工具/)
  assert.deepEqual(runtime.toolSpecs(), before)
})

test('应用技能按会话工具权限合并，跨应用去重，撤权即时生效', async t => {
  let tools = [view.id, ticket.id]
  const host = createTestHostPort({ policyFor: () => ({ tools }) })
  const runtime = createRuntime({
    host, namespace: 'test', identity: async () => ({ accountId: 'test' }),
    applications: [{ id: 'demo', name: 'Demo', skills: ['shared', 'welcome'], capabilities: [hello] }],
  })
  runtime.install({ id: 'support', name: 'Support', skills: ['shared', 'billing'], capabilities: [tickets] })
  t.after(runtime.mount())
  const both = await runtime.openFree({ context: {}, skills: ['shared', 'extra'], tools })
  const one = await runtime.openFree({ context: {}, skills: [], tools: [ticket.id] })
  const external = await host.session.create({ title: 'DSH', workspace: '' })
  assert.match(host.renderPrompt(both.sessionId), /会话技能 shared、welcome、billing、extra$/)
  assert.match(host.renderPrompt(one.sessionId), /会话技能 shared、billing$/)
  assert.match(host.renderPrompt(external), /会话技能 shared、welcome、billing$/)
  tools = [view.id]
  assert.doesNotMatch(host.renderPrompt(both.sessionId), /billing/)
  assert.doesNotMatch(host.renderPrompt(one.sessionId), /会话技能/)
})

test('引用同 ID 的另一份界面或占用另一能力组件时拒绝装配', () => {
  const surface = view.surface!
  const clone = { ...view, id: 'another', surface: { ...surface } }
  assert.throws(() => setup(hello, { id: 'demo', tools: [clone] }), /界面 ID 冲突/)
  clone.surface.id = 'new'
  assert.throws(() => setup(hello, { id: 'demo', tools: [clone] }), /重名/)
})

test('迁移表单不暴露旧 draft 参数，未迁移表单保留 v4 建议，动作从不注册成工具', () => {
  const specs = setup(hello, tickets).toolSpecs()
  const { properties } = specs.find(s => s.name === ticket.id)!.parameters
  assert.deepEqual(Object.keys(properties), ['ticketId'])
  assert.ok(specs.some(s => s.name === 'form_get_values'))
  assert.ok(specs.some(s => s.name === 'form_propose'))
  assert.ok(specs.every(s => !['addNote','triage','confirm','submit'].includes(s.name)))
  assert.ok(!('draft' in specs[0].parameters.properties))

  const legacySpecs = setup(hello, { id: 'legacy', tools: [legacyTicket] }).toolSpecs()
  const legacyProperties = legacySpecs.find(s => s.name === ticket.id)!.parameters.properties
  assert.deepEqual(Object.keys(legacyProperties), ['ticketId', 'draft'])
  assert.deepEqual(Object.keys((legacyProperties.draft as any).properties), ['note'])
  assert.equal((legacyProperties.draft as any).additionalProperties, false)
  assert.ok(!legacySpecs.some(s => s.name === 'form_get_values' || s.name === 'form_propose'))
})

test('迁移表单与未迁移插件可在同一运行时共存，各自使用对应的建议通道', () => {
  const legacy = {
    ...legacyTicket,
    id: 'legacy_ticket_open',
    surface: { ...legacyForm, id: 'legacy.ticket.detail', rendererId: 'legacy.ticket' },
  }
  const specs = setup(hello, tickets, { id: 'legacy', tools: [legacy] }).toolSpecs()
  const migrated = specs.find(spec => spec.name === ticket.id)!
  const old = specs.find(spec => spec.name === legacy.id)!
  assert.equal(Object.hasOwn(migrated.parameters.properties, 'draft'), false)
  assert.ok(Object.hasOwn(old.parameters.properties, 'draft'))
  assert.equal(specs.filter(spec => spec.name === 'form_get_values').length, 1)
  assert.equal(specs.filter(spec => spec.name === 'form_propose').length, 1)
})

for (const [label, patch] of Object.entries({
  '缺少读取方法': { resolver: { ...ticket.resolver, resolve: undefined } },
  '工具名称非法': { id: 'x y' },
  '缺少描述': { description: '' },
  '缺少模型投影': { toAgent: undefined },
  '缺少输入契约': { resolver: { ...ticket.resolver, input: {} } },
  '保留参数': { resolver: { ...ticket.resolver, input: object({ draft: string() }) } },
})) test('拒绝错误工具 · ' + label, () => {
  assert.throws(() => setup({ id: 'demo', tools: [{ ...ticket, ...patch } as Tool] }))
})

for (const [label, patch] of Object.entries({
  '界面 ID 非法': { id: '0.' },
  '无标题': { title: ' ' },
  '不支持的界面类型': { kind: 'task' },
  '显示数据与读取结果不匹配': { dataSchema: object({}) },
  '未声明建议字段': { agentFields: ['unknown'] },
  '建议字段重复': { agentFields: ['note','note'] },
  '重复动作': { actions: [action, action] },
  '缺少执行器': { actions: [{ ...action, executor: undefined }] },
  '缺少材料映射': { actions: [{ ...action, inputFrom: null }] },
  '选中名词为空': { selection: { noun: ' ' } },
  '选中数量为零': { selection: { noun: '单', max: 0 } },
  '选中数量过多': { selection: { noun: '单', max: 51 } },
  '选中数量非整数': { selection: { noun: '单', max: 1.1 } },
  '可读路径不是数组': { readable: '/note' },
  '可读路径非法': { readable: ['note'] },
  '可读路径未在字段声明中': { readable: ['/unknown'] },
  '可读路径重复': { readable: ['/note', '/note'] },
  '可建议路径不是数组': { suggestible: '/note' },
  '可建议路径未在字段声明中': { suggestible: ['/unknown'] },
  '可建议路径超出可读范围': { readable: ['/note'], suggestible: ['/decision'] },
  '可建议路径重复': { suggestible: ['/note', '/note'] },
  '未声明可读路径但声明可建议路径': { readable: undefined, suggestible: ['/note'] },
  '依赖声明不是对象': { dependencies: [] },
  '依赖目标非法': { dependencies: { note: [] } },
  '依赖目标未在字段声明中': { dependencies: { '/unknown': [] } },
  '依赖目标超出可读范围': { readable: ['/note'], dependencies: { '/decision': [] } },
  '依赖列表不是数组': { dependencies: { '/note': 'note' } },
  '依赖字段非法': { dependencies: { '/note': ['note'] } },
  '依赖字段未在字段声明中': { dependencies: { '/note': ['/unknown'] } },
  '依赖字段超出可读范围': { readable: ['/note'], dependencies: { '/note': ['/decision'] } },
  '未声明可读路径但声明依赖': { readable: undefined, dependencies: { '/note': [] } },
})) test('拒绝错误界面 · ' + label, () => {
  assert.throws(() => setup({ id: 'demo', tools: [{ ...ticket, surface: { ...form, ...patch } } as Tool] }))
})

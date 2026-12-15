import test from 'node:test'
import assert from 'node:assert/strict'
import { createRuntime, CODES, defineTool, object, string, type SessionProfile, type ReadContext } from '../src/index.ts'
import { createTestHostPort, createMemoryStore } from '../src/testing/host.ts'
import { createDemoDomain } from '../workspace/compose.ts'
import createWeatherCapability from '../capabilities/weather/capability.ts'
import { fixtureForecast } from '../capabilities/weather/fixture.ts'
import { app, legacyApp, legacyApplications, stamp, form, open } from './support/runtime.ts'

test('从任务临时预览天气，不传递办理入口，返回后保留草稿', async t => {
  const a = legacyApp(t)
  const { ws, agent } = await a.task()
  const weather = a.domain.applications.flatMap(app => app.capabilities).find(p => p.id === 'weather')!.tools[1]
  const fixture = createWeatherCapability({ load: fixtureForecast }).tools[1]
  let context: ReadContext | undefined
  weather.resolver.resolve = async (input, ctx) => {
    context = ctx
    return fixture.resolver.resolve(fixture.resolver.input.parse(input), ctx)
  }
  await ws.edit(await stamp(ws), { note: '已签收' })
  const before = await ws.current()
  const result = await agent.invoke({ toolId: weather.id, args: { city: '上海' } })
  assert.equal(result.state, 'dispatched')
  assert.equal((await ws.current())?.preview, true)
  assert.equal(context?.entryRef, undefined)
  await ws.back()
  assert.deepEqual(await ws.current(), before)
  await assert.rejects(ws.back(), { code: CODES.staleWorkspace })
})

test('漫游会话各自独立，非任务 Scope 同样复用会话并更新上下文', async t => {
  const a = app(t)
  const A = await a.direct()
  const B = await a.free()
  assert.notEqual(A.ref.sessionId, B.ref.sessionId)
  assert.equal(await B.ws.current(), null)
  const spec = { title: '文档', scope: { type: 'doc', id: 'readme' }, profile: a.profile }
  const doc = await a.runtime.openScoped(spec)
  assert.equal((await a.runtime.agentFor(doc).invoke(open)).state, 'dispatched')
  const updated = await a.runtime.openScoped({ ...spec, profile: { context: { title: '更新' }, skills: [], tools: [] } })
  assert.deepEqual(updated, doc)
  assert.match(a.host.renderPrompt(doc.sessionId), /更新/)
  assert.equal(await a.runtime.workspaceFor(updated).current(), null)
  assert.equal((await a.runtime.agentFor(doc).invoke(open)).state, 'rejected')
})

test('主题存储按账户、工作区与类型隔离，新运行时恢复宿主会话与草稿', async () => {
  const host = createTestHostPort()
  const kv = createMemoryStore('storage')
  const demoTickets = createDemoDomain()
  const domain = { ...demoTickets, applications: legacyApplications(demoTickets.applications) }
  const make = (actor: string, workspace: string) => createRuntime({ ...domain,
    host: { ...host, store: { open: async () => kv } }, workspace, identity: async () => ({ accountId: actor }) })
  const profile = { tools: ['ticket_open'], context: {}, skills: [] }
  const spec = { title: '文档', scope: { type: 'doc', id: '1' }, profile, entry: open }
  const runtime = make('E1001', 'a')
  const original = await runtime.openScoped(spec)
  const ws = runtime.workspaceFor(original)
  await ws.edit(await stamp(ws), { note: '持久草稿' })
  const later = make('E1001', 'a')
  const restored = await later.openScoped(spec)
  assert.deepEqual(restored, original)
  assert.deepEqual((await form(later.workspaceFor(restored))).draft, { note: '持久草稿' })
  for (const runtime of [make('E1001', 'b'), make('another', 'a')]) {
    const ref = await runtime.openScoped({ ...spec, entry: undefined })
    assert.notEqual(ref.sessionId, original.sessionId)
  }
  const other = await runtime.openScoped({ ...spec, scope: { type: 'project', id: '1' } })
  assert.notEqual(other.sessionId, original.sessionId)
})

test('主题恢复只在业务版本一致时恢复旧草稿，迁移表单不恢复旧草稿', async () => {
  const host = createTestHostPort()
  const kv = createMemoryStore('storage')
  const demo = createDemoDomain()
  const legacyDomain = { ...demo, applications: legacyApplications(demo.applications) }
  const make = (domain: ReturnType<typeof createDemoDomain>) => createRuntime({
    ...domain,
    host: { ...host, store: { open: async () => kv } },
    workspace: 'w',
    identity: async () => ({ accountId: 'E1001' }),
  })
  const profile = { tools: ['ticket_open'], context: {}, skills: [] }
  const spec = (id: string) => ({
    title: '文档', scope: { type: 'doc', id }, profile, entry: open,
  })

  const legacy = make(legacyDomain)
  const changed = await legacy.openScoped(spec('revision-changed'))
  const changedWs = legacy.workspaceFor(changed)
  await changedWs.edit(await stamp(changedWs), { note: '旧版本草稿' })
  const direct = await legacy.openFree(profile)
  await legacy.agentFor(direct).invoke(open)
  const directWs = legacy.workspaceFor(direct)
  const submitted = await directWs.submit({
    ...await stamp(directWs), actionId: 'addNote', fields: { note: '另一会话写入' }, submissionId: 'revision-bump',
  })
  assert.equal(submitted.state, 'committed')
  const legacyAgain = make(legacyDomain)
  const reopened = await legacyAgain.openScoped(spec('revision-changed'))
  assert.deepEqual((await form(legacyAgain.workspaceFor(reopened))).draft, {})

  const migrated = await legacy.openScoped(spec('migrated-form'))
  const migratedWs = legacy.workspaceFor(migrated)
  await migratedWs.edit(await stamp(migratedWs), { note: '迁移前草稿' })
  const next = make(demo)
  const migratedAgain = await next.openScoped(spec('migrated-form'))
  const migratedForm = await form(next.workspaceFor(migratedAgain))
  assert.equal(migratedForm.editing?.supported, true)
  assert.deepEqual(migratedForm.draft, {})
})

for (const surface of [false, true]) test('异步取数期间撤权，结果不派发 · ' + (surface ? '视图' : '文字'), async () => {
  let allowed = true
  const events: unknown[] = []
  const host = createTestHostPort({ policyFor: () => allowed ? { tools: 'all' } : null })
  const data = object({})
  const tool = defineTool({
    id: 'slow', description: '查询',
    resolver: { input: data, output: data, async resolve() { await Promise.resolve(); allowed = false; return { data: {} } } },
    surface: surface ? { id: 'demo', kind: 'view', rendererId: 'demo', title: '示例', dataSchema: data } : undefined,
    toAgent: () => ({}),
  })
  const runtime = createRuntime({ host, namespace: 'test', applications: [{ id: 'demo', name: 'Demo', capabilities: [{ id: 'demo', tools: [tool] }] }],
    identity: async () => ({ accountId: '1' }), onEvent: event => events.push(event) })
  const ref = await runtime.openFree({ tools: ['slow'], context: {}, skills: [] })
  const result = await runtime.agentFor(ref).invoke({ toolId: tool.id, args: {} })
  assert.equal(result.state, 'rejected')
  assert.equal(result.code, CODES.sessionForbidden)
  assert.deepEqual(events, [])
})

test('无业务动作的本地表单使用常量 Resolver 并可独立建议', async () => {
  const data = object({})
  const tool = defineTool({ id: 'local', description: '本地配置',
    resolver: { input: data, output: data, resolve: () => ({ data: {} }) },
    surface: { kind: 'form', id: 'options', title: '配置', rendererId: 'options', dataSchema: data,
      fields: object({ name: string() }), agentFields: ['name'], actions: [] },
    toAgent: () => ({}),
  })
  const runtime = createRuntime({ host: createTestHostPort(), namespace: 'local', applications: [{ id: 'demo', name: 'Demo', capabilities: [{ id: 'options', tools: [tool] }] }],
    identity: async () => ({ accountId: '1' }) })
  const profile: SessionProfile = { tools: [tool.id], context: {}, skills: [] }
  const ref = await runtime.openFree(profile)
  const agent = runtime.agentFor(ref)
  const ws = runtime.workspaceFor(ref)
  assert.equal((await agent.invoke({ toolId: 'local', args: {} })).state, 'dispatched')
  const { generation, draftVersion } = await stamp(ws)
  await ws.settle(await agent.propose(generation, draftVersion, { name: '示例' }), 'accepted')
  assert.deepEqual((await form(ws)).draft, { name: '示例' })
  assert.equal((await form(ws)).actions.length, 0)
})

test('显式工具列表、无宿主身份、未知工具', async t => {
  const a = app(t)
  const ref = await a.runtime.openFree({ tools: ['ticket_open'], context: {}, skills: [] })
  assert.deepEqual(a.host.inspect.restricted(ref.sessionId), ['form_get_values', 'form_propose', 'ticket_open'])
  const text = await a.runtime.openFree({ tools: ['weather_query'], context: {}, skills: [] })
  assert.deepEqual(a.host.inspect.restricted(text.sessionId), ['weather_query'])
  assert.equal((await a.host.callTool('ticket_open')).status, 'unavailable')
  assert.equal((await a.runtime.agentFor(ref).invoke({ toolId: 'fake', args: {} })).state, 'rejected')
  assert.equal('submit' in a.runtime.agentFor(ref), false)
  assert.equal('invoke' in a.runtime.workspaceFor(ref), false)
})

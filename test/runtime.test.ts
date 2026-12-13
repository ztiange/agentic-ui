import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, createAgenticUI, type Surface } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { createHelloWorldPlugin } from '../plugins/hello-world/plugin.ts'
import { callJson } from './support/hello.ts'

function setup() {
  const port = createTestHostPort()
  const { currentOf, canAccess, policyFor } = port.session
  const plugin = createHelloWorldPlugin()
  const options = {
    namespace: 'greet',
    identity: async () => ({ accountId: 'alice' }),
    plugins: [plugin],
    host: {
      session: { currentOf, canAccess, policyFor },
      tools: port.tools,
      prompt: port.prompt,
      http: port.http,
    },
  }
  return { options, plugin, port }
}

test('只读宿主无需 store 和 session.create，使用已有会话，挂载一次', async t => {
  const { options, plugin, port } = setup()
  plugin.readTools = [{
    name: 'who', description: '当前身份', parameters: {},
    execute: async (_, ctx) => ctx,
  }]
  const id = await port.session.create({ title: '已有会话', workspace: '' })
  const ui = createAgenticUI(options)
  await ui.ready
  t.after(ui.mount())
  assert.throws(() => ui.mount(), /已经挂载/)
  assert.deepEqual([...port.inspect.routes.keys()], ['/agentic'])
  assert.deepEqual([...port.inspect.tools.keys()], ['who', 'greet_ui_hello_world', 'greet_ui_hello_person'])
  assert.deepEqual(port.inspect.promptSections.map(s => s.name), ['greet:surfaces', 'greet:selection-context'])
  assert.doesNotMatch(port.renderPrompt(id), /任务|草稿|落锤|draft/)
  assert.equal(port.renderPrompt('unknown'), '')
  assert.deepEqual(await port.callTool('who', {}, id), { status: 'ok', data: { accountId: 'alice', sessionId: id } })
  assert.equal((await port.callTool('greet_ui_hello_world', {}, id)).data.target.view, 'hello')
  assert.equal((await port.callTool('greet_ui_hello_person', { name: '   ' }, id)).code, CODES.badDraft)
  assert.equal((await port.callTool('greet_ui_hello_world', { draft: {} }, id)).code, CODES.noDraft)
})

test('只读实例及自定义前缀下的 HTTP 路由均不提供工作流能力', async t => {
  const { options, port } = setup()
  const ui = createAgenticUI({ ...options, prefix: '/preview/' })
  const dispose = ui.mount()
  const { url, close } = await port.listen()
  t.after(async () => { await dispose(); await close() })
  for (const key of ['confirm', 'proposeSurface', 'settleProposal', 'lookupSession', 'taskSectionOf']) {
    assert.equal(key in ui, false)
  }
  assert.deepEqual(Object.keys(ui.routes).sort(), ['events', 'navigateAck', 'selection', 'status', 'surfaces'])
  assert.equal((await callJson(url, ui.routes.status)).body.ready, true)
  for (const path of ['tasks', 'tasks/id', 'bindings', 'select', 'bind', 'proposals/settle', 'confirm']) {
    const method = path.startsWith('tasks') || path === 'bindings' ? 'GET' : 'POST'
    const result = await callJson(url, '/preview/' + path, { method })
    assert.equal(result.status, 404)
    assert.equal(result.body.code, CODES.unknownRoute)
    assert.deepEqual(result.body.data.routes, Object.values(ui.routes))
  }
  assert.equal(port.inspect.sessions.size, 0)
})

test('只读入口拒绝工作流声明和工具重名，注册前失败', () => {
  const { options, plugin, port } = setup()
  const surface = plugin.surfaces[0]
  const invalid: Partial<Surface>[] = [
    { scope: 'task' }, { scope: 'object' }, { kind: 'form' },
    { draft: { fields: [] } }, { appliesTo: { taskTypes: ['demo'] } },
  ]
  for (const patch of invalid) {
    plugin.surfaces = [{ ...surface, ...patch }]
    assert.throws(() => createAgenticUI(options), { code: CODES.badPlugin })
  }
  plugin.surfaces = [surface]
  plugin.readTools = [{
    name: 'custom_ui_hello_world', description: '冲突', parameters: {}, execute: async () => ({}),
  }]
  assert.throws(() => createAgenticUI({ ...options, toolPrefix: 'custom' }), { code: CODES.badPlugin })
  assert.equal(port.inspect.tools.size + port.inspect.routes.size, 0)
})

test('页面解析不读取绑定，错误的导航目标不产生事件', async () => {
  const { options, plugin, port } = setup()
  const events: unknown[] = []
  const id = await port.session.create({ title: '已有会话', workspace: '' })
  for (const target of [{ kind: 'task' }, { kind: 'object' }, { kind: 'page', view: ' ' }] as const) {
    plugin.resolveTarget = async ({ binding, detail }) => {
      assert.equal(binding, null)
      assert.equal(detail, null)
      return target
    }
    const ui = createAgenticUI({ ...options, onEvent: event => events.push(event) })
    await assert.rejects(ui.openSurface(id, { surface: 'hello.world' }), { code: CODES.domainError })
  }
  assert.deepEqual(events, [])
})

test('异步查询或视图解析期间撤权，丢弃迟到的结果', async () => {
  const { options, plugin, port } = setup()
  const id = await port.session.create({ title: '已有会话', workspace: '' })
  let enabled = true
  options.host.session.policyFor = () => enabled ? { tools: 'all' } : null
  const events: unknown[] = []
  plugin.readTools = [{
    name: 'facts', description: '查询', parameters: {},
    execute: async () => {
      enabled = false
      return { value: 'private' }
    },
  }]
  plugin.resolveTarget = async () => {
    enabled = false
    return { kind: 'page', view: 'hello' }
  }
  const ui = createAgenticUI({ ...options, onEvent: event => events.push(event) })
  const dispose = ui.mount()
  try {
    for (const name of ['facts', 'greet_ui_hello_world']) {
      enabled = true
      const result = await port.callTool(name, {}, id)
      assert.equal(result.code, CODES.sessionForbidden)
      assert.equal(result.data, null)
    }
    assert.deepEqual(events, [])
  } finally {
    await dispose()
  }
})

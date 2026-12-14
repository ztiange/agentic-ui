import test from 'node:test'
import assert from 'node:assert/strict'
import { defineApplication, object } from '../src/index.ts'

test('DSH 服务端入口可由 Node 加载并导出插件', async () => {
  // 按运行时路径加载，DSH 子工程继续使用自己的类型检查配置。
  const entry = new URL('../workspace/dsh/index.js', import.meta.url)
  const plugin = await import(entry.href)
  assert.equal(plugin.name, 'agenticui-workspace')
  assert.equal(typeof plugin.apply, 'function')
})

test('DSH 只给服务端创建的演示 Agent 安装工具、限制和提示段', async () => {
  const plugin = await import(new URL('../workspace/dsh/index.js', import.meta.url).href)
  const routes = new Map<string, Function>()
  const listeners = new Map<string, Function>()
  const disposers: Function[] = []
  const tools: string[] = []
  let service!: { registerApplication(application: import('../src/application.ts').Application): () => void }
  const output = object({})
  const application = defineApplication({
    id: 'extra', name: '额外应用', capabilities: [{ id: 'extra', tools: [{
      id: 'extra_open', description: '打开外部页面',
      surface: { kind: 'view', id: 'extra.detail', title: '详情', rendererId: 'extra.card', dataSchema: output },
      resolver: { input: object({}), output, resolve: () => ({ data: {} }) },
      toAgent: () => ({}),
    }] }],
  })
  const navigation = new Map<string, Function>()
  const prompts: string[] = []
  const restrictions: string[][] = []
  const agentCreated = (id: string) => listeners.get('agent/created')!({
    agent: { session: { id }, ctx: {
      effect: (install: Function) => install(),
      tools: {
        register: (spec: { name: string, execute: Function }) => {
          tools.push(spec.name)
          if (spec.name === 'open_pending_tasks') navigation.set(id, spec.execute)
        },
        restrict: ({ allow }: { allow: string[] }) => restrictions.push(allow),
      },
      systemPrompt: { section: (spec: { name: string }) => prompts.push(spec.name) },
    } },
  })
  let attempts = 0
  plugin.apply({
    provide(name: string, value: typeof service) {
      assert.equal(name, 'agenticUI')
      service = value
    },
    logger: () => ({}),
    connection: { requestRejection: (req: { trusted: boolean }) => req.trusted ? undefined : 403 },
    webServer: {
      register({ path, handler }: { path: string, handler: Function }) {
        routes.set(path, handler)
        return () => routes.delete(path)
      },
    },
    sessionController: {
      async create({ sessionId }: { sessionId: string }) {
        if (++attempts === 1) throw new Error('暂时不可用')
        agentCreated(sessionId)
        return { sessionId }
      },
    },
    effect(install: Function) {
      const dispose = install()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    on: (event: string, handler: Function) => listeners.set(event, handler),
  })
  await new Promise(resolve => setImmediate(resolve))
  agentCreated('ordinary')
  assert.equal(tools.length + prompts.length + restrictions.length, 0)
  const path = '/agentic-workspace/session'
  async function enroll(trusted = true, method = 'POST', query = '') {
    let status = 0
    let sessionId: string | undefined
    let hasTasks: boolean | undefined
    await routes.get(path)!({ url: path + query, method, trusted }, {
      writeHead(code: number) { status = code },
      end(data: string) { ({ sessionId, hasTasks } = JSON.parse(data)) },
    })
    return { status, sessionId, hasTasks }
  }
  assert.equal((await enroll(false)).status, 403)
  assert.equal((await enroll(true, 'GET')).status, 405)
  assert.equal(attempts, 0)
  const unregister = service.registerApplication(application)
  assert.throws(() => service.registerApplication(application), /重复应用/)
  unregister()
  const remove = service.registerApplication(application)
  assert.equal((await enroll()).status, 503)
  assert.throws(() => service.registerApplication(application), /重启 DSH/)
  const [one, two] = await Promise.all([enroll(), enroll()])
  assert.equal(one.status, 200)
  assert.ok(one.sessionId)
  assert.equal(one.hasTasks, true)
  assert.deepEqual(two, one)
  assert.deepEqual(await enroll(), one)
  assert.equal(attempts, 2)
  agentCreated('another')
  const { createDemoDomain } = await import('../workspace/compose.ts')
  const { createRuntime } = await import('../src/index.ts')
  const { createTestHostPort } = await import('../src/testing/host.ts')
  const expected = createRuntime({ ...createDemoDomain(), host: createTestHostPort() })
  assert.deepEqual(tools, [...expected.toolSpecs().map(spec => spec.name), 'extra_open', 'open_pending_tasks'])
  assert.ok(tools.includes('greet_ui_hello_person'))
  assert.deepEqual(prompts, [
    'greet:surfaces',
    'greet:answer-weather_openui_query',
    'greet:answer-quotes_openui_query',
    'greet:answer-tickets_query',
    'greet:context',
    'greet:selection-context',
  ])
  assert.equal(restrictions.length, 1)
  assert.equal((await enroll(true, 'POST', '?mode=unknown')).status, 400)
  const before = tools.length
  const text = () => enroll(true, 'POST', '?mode=text')
  const [second, same] = await Promise.all([text(), text()])
  assert.equal(second.status, 200)
  assert.equal(second.hasTasks, false)
  assert.notEqual(second.sessionId, one.sessionId)
  assert.deepEqual(second, same)
  assert.deepEqual(await enroll(true, 'POST', '?mode=visual'), one)
  assert.equal(attempts, 3)
  assert.deepEqual(tools.slice(before), ['weather_query', 'weather_openui_query', 'quotes_openui_query', 'tickets_query'])
  assert.equal(restrictions.length, 2)
  async function query(sessionId: string | undefined, name: string, trusted = true) {
    const url = '/agentic-workspace/query'
    let status = 0
    let body
    await routes.get(url)!({
      url, trusted, method: 'POST',
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ sessionId, name, args: { days: 30 } })) },
    }, {
      writeHead(code: number) { status = code },
      end(data: string) { body = JSON.parse(data) },
    })
    return { status, body }
  }
  assert.equal((await query(one.sessionId, 'tickets_query', false)).status, 403)
  assert.equal((await query(second.sessionId, 'tickets_query')).status, 403)
  assert.equal((await query('ordinary', 'tickets_query')).status, 403)
  assert.equal((await query(one.sessionId, 'unknown')).status, 403)
  const result = await query(one.sessionId, 'tickets_query')
  assert.equal(result.status, 200)
  assert.equal((result.body as any).result.data.totalCount, 6)
  const snapshot = '/agentic-workspace/selection'
  function read(id: string, trusted = true) {
    let status = 0
    routes.get(snapshot)!({ url: snapshot + '?sessionId=' + id, method: 'GET', trusted }, {
      writeHead(code: number) { status = code }, end() {},
    })
    return status
  }
  assert.equal(read(one.sessionId), 200)
  assert.equal(read(one.sessionId, false), 403)
  assert.equal(read('ordinary'), 403)
  const start = navigation.get(one.sessionId)!
  assert.equal((await start({}, { agent: { session: { id: second.sessionId } } })).status, 'error')
  const prior = tools.length
  const exec = { agent: { session: { id: one.sessionId } } }
  assert.equal((await start({}, exec)).status, 'ok')
  assert.deepEqual(tools.slice(prior), ['greet_ui_weather_forecast', 'ticket_open', 'open_pending_tasks'])
  assert.equal(navigation.has(second.sessionId!), false)
  assert.equal((await start({}, exec)).status, 'ok')
  assert.equal(attempts, 4, '重复导航应复用同一条 DSH 会话')
  remove()
  assert.equal(read(one.sessionId), 403)
  assert.equal((await enroll()).status, 503)
  for (const dispose of disposers.reverse()) dispose()
  assert.equal(routes.size, 0)
})

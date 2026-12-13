import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, createRuntime, defineTool, object } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { createDemoDomain } from '../workspace/compose.ts'
import { callJson, readSseEvent, withTimeout, WORKSPACE } from './support/hello.ts'

async function start() {
  let now = Date.now()
  const restricted = new Map<string, string[]>()
  const revoked = new Set<string>()
  const port = createTestHostPort({
    policyFor: id => ({ tools: restricted.get(id) ?? 'all' }),
    // 模拟由宿主验证过的两个不同访问者，每人只持有一条会话。
    canAccess: (req, id, account) => account === 'E1001' && req.headers['x-test-owner'] === id && !revoked.has(id),
  })
  const domain = createDemoDomain()
  domain.applications.push({ id: 'test', name: '测试', capabilities: [{ id: 'facts', tools: [defineTool({
    id: 'facts', description: '只读查询', resolver: { input: object({}), output: object({}), resolve: () => ({ data: {} }) },
    toAgent: () => ({ summary: 'ok' }),
  })] }] })
  const host = createRuntime({ ...domain, host: port, now: () => now })
  const dispose = host.mount()
  const { url, close } = await port.listen()
  const a = await port.session.create({ title: 'A', workspace: WORKSPACE })
  const b = await port.session.create({ title: 'B', workspace: WORKSPACE })
  const headers = (owner: string) => ({ 'x-test-owner': owner })
  const post = (owner: string, path: string, body: unknown) =>
    callJson(url, path, { method: 'POST', headers: headers(owner), body })
  async function subscribe(id: string) {
    const controller = new AbortController()
    const response = await fetch(url + host.routes.events + '?protocol=4&sessionId=' + encodeURIComponent(id), {
      headers: headers(id), signal: controller.signal,
    })
    assert.equal(response.status, 200)
    const reader = response.body!.getReader()
    const state = { buffer: '' }
    return {
      next: () => withTimeout(readSseEvent(reader, state), 2000, '事件没有送达'),
      abort: () => controller.abort(),
    }
  }
  return { host, port, url, a, b, restricted, revoked, headers, post, subscribe,
    expire: () => { now += 300_001 },
    stop: async () => { await dispose(); await close() },
  }
}

test('会话策略同时控制工具清单、提示、执行和可选中的面', async t => {
  const app = await start()
  t.after(app.stop)
  const { a, b, host, port } = app
  app.restricted.set(b, ['greet_ui_hello_person'])
  assert.deepEqual(port.inspect.restricted(b), ['greet_ui_hello_person'])
  assert.deepEqual(host.toolSpecs(b).map(tool => tool.name), port.inspect.restricted(b))
  assert.match(port.renderPrompt(b), /greet_ui_hello_person/)
  assert.doesNotMatch(port.renderPrompt(b), /greet_ui_files_browse/)
  assert.match(port.renderPrompt(a), /greet_ui_files_browse/)
  assert.equal(port.renderPrompt('not-enrolled'), '')
  assert.equal((await port.callTool('facts', {}, a)).status, 'ok')
  assert.equal((await port.callTool('facts', {}, b)).code, CODES.sessionForbidden)
  assert.equal((await port.callTool('greet_ui_hello_world', {}, b)).code, CODES.sessionForbidden)
  assert.equal((await host.agentFor({ sessionId: b }).invoke({ toolId: 'greet_ui_hello_world', args: {} })).state, 'rejected')
  assert.throws(() => host.setSelection(b, { surface: 'files.browse', items: [{ id: 'f' }] }), { code: CODES.sessionForbidden })
  const list = await callJson(app.url, host.routes.surfaces + '?sessionId=' + b, { headers: app.headers(b) })
  assert.deepEqual(list.body.surfaces.map((item: { id: string }) => item.id), ['hello.person'])
})

test('两条真实 SSE 连接交错导航、选中、断线重连和权限撤销', async t => {
  const app = await start()
  t.after(app.stop)
  const { host, a, b, subscribe, post } = app
  const first = await subscribe(a)
  const second = await subscribe(b)
  await host.agentFor({ sessionId: a }).invoke({ toolId: 'greet_ui_hello_world', args: {} })
  await host.agentFor({ sessionId: b }).invoke({ toolId: 'greet_ui_hello_person', args: { name: 'B' } })
  for (const id of [b, a]) {
    const result = await post(id, host.routes.selection, { sessionId: id, surface: 'files.browse', items: [{ id }] })
    assert.equal(result.status, 200)
  }
  for (const [stream, id] of [[first, a], [second, b]] as const) {
    const nav = await stream.next()
    assert.equal(nav.sessionId, id)
    assert.equal(nav.kind, 'navigate')
    const selection = await stream.next()
    assert.equal(selection.sessionId, id)
    assert.equal(selection.items[0].id, id)
  }
  first.abort()
  await host.agentFor({ sessionId: a }).invoke({ toolId: 'greet_ui_hello_world', args: {} })
  const again = await subscribe(a)
  app.port.renderPrompt(b)
  assert.equal((await second.next()).sessionId, b)
  assert.ok(host.selectionSectionOf(a))
  app.port.renderPrompt(a)
  assert.equal((await again.next()).removed, true)
  app.revoked.add(a)
  await host.agentFor({ sessionId: a }).invoke({ toolId: 'greet_ui_hello_world', args: {} })
  await assert.rejects(again.next(), /SSE 连接提前结束/)
  second.abort()
})

test('没有会话、未授权、版本不匹配时拒绝订阅；篡改 sessionId 不能回执或清空选中', async t => {
  const app = await start()
  t.after(app.stop)
  const { host, url, a, b, post } = app
  for (const [query, status] of [['', 400], ['?sessionId=' + a, 403], ['?protocol=2&sessionId=' + b, 409]] as const) {
    const response = await fetch(url + host.routes.events + query, { headers: app.headers(b), signal: AbortSignal.timeout(2000) })
    assert.equal(response.status, status)
  }
  const result = await host.agentFor({ sessionId: a }).invoke({ toolId: 'greet_ui_hello_world', args: {} })
  assert.equal(result.state, 'dispatched')
  const { commandId } = result
  const ack = { sessionId: a, commandId, status: 'applied' }
  assert.equal((await post(b, host.routes.navigateAck, ack)).status, 403)
  assert.equal((await post(b, host.routes.navigateAck, { ...ack, sessionId: b })).body.code, CODES.badCommandId)
  host.setSelection(a, { surface: 'files.browse', items: [{ id: 'A' }] })
  assert.equal((await post(b, host.routes.selection, { sessionId: a, items: [] })).status, 403)
  assert.ok(host.selectionSectionOf(a))
  assert.equal((await post(a, host.routes.navigateAck, { commandId, status: 'applied' })).status, 400)
  const original = await post(a, host.routes.navigateAck, ack)
  assert.equal(original.status, 200)
  const conflict = await post(a, host.routes.navigateAck, { ...ack, status: 'unavailable' })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.code, CODES.navigationConflict)
  assert.deepEqual(await post(a, host.routes.navigateAck, ack), original)
  app.expire()
  assert.throws(() => host.ackNavigation(ack), { code: CODES.badCommandId })
})

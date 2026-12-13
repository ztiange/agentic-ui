import assert from 'node:assert/strict'
import test from 'node:test'
import { CODES, createAgenticHost } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { createHelloWorldPlugin } from '../plugins/hello-world/plugin.ts'
import { createHelloDomain } from './fixtures/tickets/adapter.ts'
import { ticketPlugins } from './fixtures/tickets/plugin.ts'
import { WORKSPACE, callJson, startHello, type StartOptions } from './support/hello.ts'

async function setup(t: import('node:test').TestContext, options: StartOptions = {}) {
  const app = await startHello(options)
  t.after(app.stop)
  const { taskId, confirm } = app.fixture
  const select = () => callJson(app.url, app.host.routes.select, { method: 'POST', body: { taskId } })
  const { body } = await select()
  assert.ok(body.sessionId)
  const sessionId: string = body.sessionId
  const request = { sessionId, taskId, action: confirm.action, input: confirm.input }
  return { ...app, select, sessionId, request }
}

test('同一宿主允许未绑定会话打开 DSL 页面，拒绝办理工单', async t => {
  const port = createTestHostPort()
  const domain = createHelloDomain()
  const plugins = ticketPlugins(domain.adapter)
  plugins.plugins.push(createHelloWorldPlugin())
  const host = createAgenticHost({ plugins, host: port, workspace: WORKSPACE })
  await host.ready
  t.after(host.mount())
  const menu = await port.session.create({ title: '菜单', workspace: WORKSPACE })
  const opened = await port.callTool('hello_ui_hello_person', { name: '小明' }, menu)
  assert.equal(opened.status, 'ok')
  assert.equal(opened.data.surface, 'hello.person')
  const rejected = await port.callTool('hello_ui_ticket_triage', {}, menu)
  assert.equal(rejected.code, CODES.sessionNotBound)
  assert.equal(host.bindingCount(), 0)
  assert.equal(domain.calls.execute(), 0)
})

test('插件装配保留领域草稿校验，去重后的标签仍须符合登记', async t => {
  const { port, sessionId, domain, events } = await setup(t)
  const result = await port.callTool('hello_ui_ticket_labels', {
    draft: { labels: ['Bug', 'BUG', 'Docs'] },
  }, sessionId)
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.data.payload, { labels: ['bug', 'docs'] })
  assert.equal(domain.calls.validateDraft(), 1)
  assert.equal(domain.calls.execute(), 0)
  assert.deepEqual(events.map(event => event.kind), ['proposal'])
})

test('领域返回的草稿再清洗后为空，拒绝发布空提案', async t => {
  const { port, sessionId, events } = await setup(t, {
    patchAdapter: adapter => ({ ...adapter, validateDraft: async () => ({ unknown: 'x' }) }),
  })
  const result = await port.callTool('hello_ui_ticket_labels', { draft: { labels: ['a'] } }, sessionId)
  assert.equal(result.code, CODES.emptyProposal)
  assert.equal(events.length, 0)
})

test('并发选择同一工单只建一个默认会话', async t => {
  const app = await startHello()
  t.after(app.stop)
  const results = await Promise.all(Array.from({ length: 8 }, () =>
    callJson(app.url, app.host.routes.select, { method: 'POST', body: { taskId: app.fixture.taskId } })))
  assert.ok(results.every(result => result.status === 200))
  assert.equal(new Set(results.map(result => result.body.sessionId)).size, 1)
  assert.equal(results.filter(result => result.body.created).length, 1)
  assert.equal(app.port.inspect.sessions.size, 2) // 另有测试预先创建的未绑定会话
})

test('提案按会话覆盖，旧提案和重复采用均被拒，接受不执行提交', async t => {
  const { host, sessionId, domain, events } = await setup(t)
  const first = await host.proposeSurface(sessionId, {
    surface: domain.sample.proposal.surfaceId, draft: domain.sample.proposal.draft,
  })
  const latest = await host.proposeSurface(sessionId, { surface: 'ticket.labels', draft: { labels: ['a'] } })
  assert.throws(() => host.settleProposal(sessionId, first.proposalId, 'accepted'), { code: CODES.badRequest })
  host.settleProposal(sessionId, latest.proposalId, 'accepted')
  assert.throws(() => host.settleProposal(sessionId, latest.proposalId, 'accepted'), { code: CODES.badRequest })
  assert.deepEqual(events.map(event => event.kind), ['proposal', 'proposal', 'proposal-settled'])
  assert.equal(domain.calls.execute(), 0)
})

test('已过期的确认不会继续占用待确认列表，重试不进入执行器', async t => {
  let now = Date.now()
  const { host, request, domain } = await setup(t, { domain: { now: () => now } })
  const first = await host.confirm(request)
  assert.ok(first.confirmation?.confirmationId)
  assert.equal(host.pendingConfirmations(), 1)
  now += 60_001
  assert.equal(host.pendingConfirmations(), 0)
  await assert.rejects(host.confirm({ ...request, confirmationId: first.confirmation.confirmationId }),
    { code: CODES.confirmationInvalid })
  assert.equal(domain.calls.execute(), 1)
  assert.equal(domain.backend.tickets[0].version, 1)
})

test('读取任务期间会话被撤权，不再调用领域执行器', async t => {
  let active = true
  let revokeOnRead = false
  const { host, request, domain } = await setup(t, {
    port: { policyFor: () => active ? { tools: 'all' } : null },
    patchAdapter: adapter => ({
      ...adapter, tasks: {
        ...adapter.tasks,
        async detail(id) {
          const detail = await adapter.tasks.detail(id)
          if (revokeOnRead) active = false
          return detail
        },
      },
    }),
  })
  revokeOnRead = true
  await assert.rejects(host.confirm(request), { code: CODES.sessionForbidden })
  assert.equal(domain.calls.execute(), 0)
})

test('任务详情错配时禁止跨任务提交', async t => {
  let other: string | undefined
  const { host, request, fixture, domain } = await setup(t, {
    patchAdapter: adapter => ({
      ...adapter, tasks: { ...adapter.tasks, detail: id => adapter.tasks.detail(other ?? id) },
    }),
  })
  other = fixture.otherTaskId
  await assert.rejects(host.confirm(request), { code: CODES.taskNotBound })
  assert.equal(domain.calls.execute(), 0)
})

test('无效领域校验器在注册工具和打开存储前即失败', () => {
  const port = createTestHostPort()
  const plugins = ticketPlugins(createHelloDomain().adapter)
  assert.throws(() => createAgenticHost({
    // @ts-expect-error 模拟 JavaScript 调用方传入无效的领域校验器
    plugins: { ...plugins, validateDraft: 'invalid' }, host: port, workspace: WORKSPACE,
  }), { code: CODES.badPlugin })
  assert.equal(port.inspect.tools.size, 0)
  assert.equal(port.inspect.stores.size, 0)
})

test('一个会话并发绑定不同任务时，只能有一个任务取得归属', async t => {
  const { port, host, url, unboundSessionId, fixture } = await setup(t)
  const { taskId, otherTaskId, accountId } = fixture
  const other = await callJson(url, host.routes.select, { method: 'POST', body: { taskId: otherTaskId } })
  assert.equal(other.status, 200)
  const store = port.inspect.stores.get('hello_binding')!
  const put = store.put
  store.put = async (key, value) => {
    await new Promise(resolve => setTimeout(resolve, 25))
    await put(key, value)
  }
  const results = await Promise.all([taskId, otherTaskId].map(id =>
    callJson(url, host.routes.bind, { method: 'POST', body: { taskId: id, sessionId: unboundSessionId } })))
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409])
  assert.equal(results.find(result => result.status === 409)?.body.code, 'session-bound-elsewhere')
  const owner = host.lookupSession(unboundSessionId, { accountId, namespace: 'hello' })
  assert.equal(owner?.taskId, results.find(result => result.status === 200)?.body.binding.taskId)
})

test('并发兑换同一个句柄只提交一次，只发一条变更事件', async t => {
  const { host, request, domain, events } = await setup(t)
  const first = await host.confirm(request)
  assert.ok(first.confirmation?.confirmationId)
  const retry = { ...request, confirmationId: first.confirmation.confirmationId }
  const results = await Promise.allSettled([host.confirm(retry), host.confirm(retry)])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected')?.reason.code, CODES.confirmationInvalid)
  assert.equal(host.pendingConfirmations(), 0)
  assert.equal(domain.calls.execute(), 2) // 一次生成摘要，一次提交
  assert.equal(domain.backend.tickets[0].version, 2)
  assert.deepEqual(events.map(event => event.kind), ['task-changed'])
})

test('HTTP 确认在读完任务后再次核对访问者的会话权限', async t => {
  let active = true
  let revoke = false
  const { host, request, url, domain } = await setup(t, {
    port: { canAccess: () => active },
    patchAdapter: adapter => ({
      ...adapter, tasks: {
        ...adapter.tasks,
        async detail(id) {
          const detail = await adapter.tasks.detail(id)
          if (revoke) active = false
          return detail
        },
      },
    }),
  })
  revoke = true
  const result = await callJson(url, host.routes.confirm, { method: 'POST', body: request })
  assert.equal(result.status, 403)
  assert.equal(result.body.code, CODES.sessionForbidden)
  assert.equal(domain.calls.execute(), 0)
})

test('领域返回空凭据、过期或无效时间时不签发句柄', async t => {
  for (const fields of [{ credential: '' }, { expiresAt: '2000-01-01T00:00:00Z' }, { expiresAt: 'invalid' }]) {
    const { host, request } = await setup(t, {
      patchAdapter: adapter => ({
        ...adapter,
        execute: async () => ({
          ok: false, needConfirmation: true, confirmation: { summary: {}, credential: 'sample', ...fields },
        }),
      }),
    })
    await assert.rejects(host.confirm(request), { code: CODES.confirmationUnavailable })
    assert.equal(host.pendingConfirmations(), 0)
  }
})

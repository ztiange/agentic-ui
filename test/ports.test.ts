import assert from 'node:assert/strict'
import test from 'node:test'
import { validateUIHostPort, createRuntime, CODES } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { createHelloWorldCapability } from '../capabilities/hello-world/capability.ts'
import { app } from './support/runtime.ts'

test('完整宿主和仅接入既有会话的宿主都可以挂载', async t => {
  const port = createTestHostPort()
  assert.equal(validateUIHostPort(port), port)
  const host = { ...port, session: { ...port.session, create: undefined }, store: undefined }
  const ui = createRuntime({ namespace: 'demo', identity: async () => ({ accountId: 'test' }), host })
  ui.install({ id: 'demo', name: 'Demo', capabilities: [createHelloWorldCapability()] })
  const dispose = ui.mount()
  t.after(dispose)
  const sessionId = await port.session.create({ title: 'test', workspace: '' })
  assert.equal((await port.callTool('greet_ui_hello_world', {}, sessionId)).status, 'ok')
  await assert.rejects(ui.openFree({ context: {}, tools: [], skills: [] }), { code: CODES.notReady })
  assert.throws(() => ui.mount())
  assert.throws(() => ui.install({ id: 'demo', name: 'Demo', capabilities: [createHelloWorldCapability()] }))
  await dispose()
  assert.equal(port.inspect.routes.size, 0)
})

for (const [group, fields] of Object.entries({
  session: ['policyFor','canAccess','currentOf'], tools: ['register','restrict'],
  prompt: ['register'], http: ['route','fence'],
})) {
  test('宿主必需方法 · ' + group, () => {
    const host = createTestHostPort()
    const member = host[group as keyof typeof host]
    for (const name of fields) {
      assert.throws(() => validateUIHostPort({ ...host, [group]: { ...member, [name]: null } }), { code: 'bad-port' })
    }
  })
}

test('可选服务一旦提供也必须实现接口', () => {
  const host = createTestHostPort()
  assert.throws(() => validateUIHostPort({ ...host, store: {} }))
  assert.throws(() => validateUIHostPort({ ...host, session: { ...host.session, create: 1 } }))
})

test('主题存储不可用时拒绝创建重复会话，普通表单仍能使用', async t => {
  const a = app(t, { storeUnavailable: true })
  await assert.rejects(a.task(), { code: CODES.storageUnavailable })
  assert.equal(a.host.inspect.sessions.size, 0)
  await a.direct()
})

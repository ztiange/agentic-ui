/**
 * 端口校验的契约测试：装配期就查，缺端口立刻报错。
 *
 * 装配期失败是故意的：端口少一个，错误会拖到某个用户动作上才炸，
 * 那时已经分不清是业务拒绝还是框架没接好。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { AgenticError, validateDomainAdapter, validateHostPort } from '../src/index.ts'

function adapter(overrides: Record<string, any> = {}) {
  return {
    namespace: 'hello',
    identity: async () => ({ accountId: 'E1001' }),
    tasks: { list: async () => [], detail: async () => ({}) },
    fingerprintOf: () => 'fp',
    resolveTarget: async () => ({ kind: 'page' }),
    execute: async () => ({ ok: true, data: null }),
    ...overrides,
  }
}

function port(overrides: Record<string, any> = {}) {
  return {
    session: { create: async () => 's-1', currentOf: () => null, policyFor: () => null, canAccess: () => false },
    tools: { register: () => {}, restrict: () => {} },
    prompt: { register: () => {} },
    http: { route: () => () => {}, fence: () => false },
    store: { open: async () => ({}) },
    ...overrides,
  }
}

function expectRejected(action: () => unknown, code: string) {
  try {
    action()
  } catch (error) {
    assert.equal(error instanceof AgenticError, true, `应抛 AgenticError，实际 ${String(error)}`)
    assert.equal( (error as AgenticError).status, 500)
    assert.equal( (error as AgenticError).code, code)
    return
  }
  throw new Error(`期望被拒 ${code}，实际通过了`)
}

test('领域适配器：完整的一份通过校验', () => {
  const value = adapter()
  assert.equal(validateDomainAdapter(value), value)
})

test('领域适配器：namespace 必须是非空字符串', () => {
  expectRejected(() => validateDomainAdapter(adapter({ namespace: '' })), 'bad-port')
  expectRejected(() => validateDomainAdapter(adapter({ namespace: 7 })), 'bad-port')
})

test('领域适配器：必填端口缺一不可', () => {
  for (const key of ['identity', 'fingerprintOf', 'resolveTarget', 'execute']) {
    expectRejected(() => validateDomainAdapter(adapter({ [key]: undefined })), 'bad-port')
  }
  expectRejected(() => validateDomainAdapter(adapter({ tasks: undefined })), 'bad-port')
  expectRejected(() => validateDomainAdapter(adapter({ tasks: { list: async () => [] } })), 'bad-port')
  expectRejected(() => validateDomainAdapter(null), 'bad-port')
})

test('领域适配器：可选端口给了就必须是对的', () => {
  expectRejected(() => validateDomainAdapter(adapter({ validateDraft: 'x' })), 'bad-port')
  expectRejected(() => validateDomainAdapter(adapter({ renderContext: 'x' })), 'bad-port')
  expectRejected(() => validateDomainAdapter(adapter({ readTools: {} })), 'bad-adapter')
  expectRejected(
    () => validateDomainAdapter(adapter({ readTools: [{ name: 't', description: 'd' }] })),
    'bad-port',
  )
  const withReadTools = adapter({
    readTools: [{ name: 't', description: 'd', parameters: {}, execute: async () => null }],
  })
  assert.equal(validateDomainAdapter(withReadTools), withReadTools)
})

test('宿主端口：完整的一份通过校验', () => {
  const value = port()
  assert.equal(validateHostPort(value), value)
})

test('宿主端口：五个端口缺一不可', () => {
  for (const key of ['session', 'tools', 'prompt', 'http', 'store']) {
    expectRejected(() => validateHostPort(port({ [key]: undefined })), 'bad-port')
  }
  expectRejected(() => validateHostPort(port({ session: { create: async () => 's-1' } })), 'bad-port')
  for (const key of ['policyFor', 'canAccess']) {
    expectRejected(() => validateHostPort(port({ session: { ...port().session, [key]: undefined } })), 'bad-port')
  }
  expectRejected(() => validateHostPort(port({ tools: { register: () => {} } })), 'bad-port')
  expectRejected(() => validateHostPort(port({ http: { route: () => () => {} } })), 'bad-port')
  expectRejected(() => validateHostPort(null), 'bad-port')
})

test('宿主端口：subprocess 可选，给了就必须有 run', () => {
  expectRejected(() => validateHostPort(port({ subprocess: {} })), 'bad-port')
  const withSubprocess = port({ subprocess: { run: async () => ({ code: 0, stdout: '', stderr: '' }) } })
  assert.equal(validateHostPort(withSubprocess), withSubprocess)
})

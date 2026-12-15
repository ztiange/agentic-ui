import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES } from '../src/index.ts'
import {
  cloneJson, projectValues, schemaForFields, validateExpected,
} from '../src/form/core.ts'
import type { JSONObject } from '../src/form/types.ts'
import {
  createFormHarness, createTicketFormHarness, generalFormFields, generalReadable,
} from './support/form.ts'

test('F03：拒绝只读字段与父对象覆盖，隐藏值不进入 Schema、提示、错误或表单状态', async t => {
  const h = await createFormHarness(t)
  await h.capture('msg-f03')
  const before = cloneJson(h.adapter.store.values)
  for (const changes of [
    { readOnly: '被改写' },
    { status: 'submitted' },
    { secret: '尝试覆盖' },
    { profile: { name: '李四', email: 'li@example.com', secret: '尝试覆盖' } },
    { profile: { name: '李四', email: 'li@example.com' } },
    { items: [{ id: 'x', label: '新成员', internal: '内部', hidden: 'x' }] },
  ]) {
    const result = await h.toolCall('form_propose', { changes }, 'msg-f03')
    assert.equal(result.status, 'error')
    assert.doesNotMatch(JSON.stringify(result), /TOP-SECRET|PROFILE-SECRET/)
  }
  assert.deepEqual(h.adapter.store.values, before)
  assert.equal(h.adapter.stats.writes, 0)
  assert.equal((await h.current())?.editing?.proposal, undefined)

  const descriptor = (await h.current())?.editing?.descriptor
  assert.ok(descriptor)
  assert.deepEqual(descriptor.readable, generalReadable)
  assert.equal(descriptor.suggestible.includes('/readOnly'), false)
  assert.equal(descriptor.suggestible.includes('/status'), false)
  const schemaProperties = descriptor.schema.properties as Record<string, any>
  assert.equal(schemaProperties.secret, undefined)
  assert.equal(schemaProperties.profile.properties.secret, undefined)
  assert.doesNotMatch(JSON.stringify(descriptor), /TOP-SECRET|PROFILE-SECRET|"secret"/)
  const state = await h.ws.current()
  assert.doesNotMatch(JSON.stringify(state), /TOP-SECRET|PROFILE-SECRET/)
  assert.doesNotMatch(h.runtime.formPromptFor(h.sessionId, { messageId: 'msg-f03' }), /TOP-SECRET|PROFILE-SECRET/)

  const parentCheck = await h.adapter.validate({ profile: { name: '李四', email: 'li@example.com', secret: 'x' } })
  assert.equal(parentCheck.valid, false)
  const readOnly = await h.toolCall('form_propose', { changes: { readOnly: 'x' } }, 'msg-f03')
  assert.equal(readOnly.status, 'error')
  assert.equal(readOnly.code, CODES.formRejected)
})

test('F07：多字段中一项不合法时整批拒绝，不发生部分写入', async t => {
  const h = await createFormHarness(t)
  await h.capture('msg-f07-invalid')
  const before = cloneJson(h.adapter.store.values)
  const result = await h.toolCall('form_propose', {
    changes: [
      { op: 'replace', path: '/title', value: '不应单独写入' },
      { op: 'replace', path: '/budget', value: -1 },
    ],
  }, 'msg-f07-invalid')
  assert.equal(result.status, 'error')
  assert.equal(result.code, CODES.formRejected)
  assert.deepEqual(h.adapter.store.values, before)
  assert.equal(h.adapter.stats.writes, 0)
  assert.equal((await h.current())?.editing?.proposal, undefined)
})

test('F07：校验返回的 effects 纳入候选、权限复核与最终一次写入', async t => {
  const h = await createFormHarness(t, {
    adapter: {
      validate({ candidate }) {
        if (Number(candidate.budget) > 100) {
          return { valid: true, effects: [{ op: 'replace', path: '/endDate', value: '2026-12-25' }] }
        }
        return { valid: true }
      },
    },
  })
  await h.capture('msg-effects')
  const result = await h.toolCall('form_propose', { changes: { budget: 200 } }, 'msg-effects')
  assert.equal(result.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.deepEqual(view.changes, [
    { op: 'add', path: '/budget', value: 200 },
    { op: 'replace', path: '/endDate', value: '2026-12-25' },
  ])
  assert.deepEqual(view.items.find(item => item.path === '/endDate')?.proposed, {
    path: '/endDate', exists: true, value: '2026-12-25',
  })
  assert.ok(view.items.some(item => item.path === '/startDate'), '依赖字段也纳入核对')
  assert.equal(h.adapter.store.values.budget, 100)

  const applied = await h.request('apply', { proposalId: view.proposalId })
  assert.equal(applied.state, 'applied')
  assert.equal(h.adapter.stats.writes, 1)
  assert.equal(h.adapter.store.values.budget, 200)
  assert.equal(h.adapter.store.values.endDate, '2026-12-25')
  assert.equal(h.adapter.store.values.startDate, '2026-12-14')
  assert.equal((await h.current())?.editing?.proposal, undefined)
})

test('F07：联动不能收敛时整批暂缓且不写入', async t => {
  const h = await createFormHarness(t, {
    adapter: {
      validate({ candidate }) {
        return {
          valid: true,
          effects: [{
            op: 'replace', path: '/endDate',
            value: candidate.endDate === '2026-12-25' ? '2026-12-26' : '2026-12-25',
          }],
        }
      },
    },
  })
  await h.capture('msg-loop')
  const result = await h.toolCall('form_propose', { changes: { budget: 200 } }, 'msg-loop')
  assert.equal(result.status, 'error')
  assert.equal(result.code, CODES.formRejected)
  assert.match(result.message, /未能收敛/)
  assert.equal(h.adapter.store.values.budget, 100)
  assert.equal(h.adapter.store.values.endDate, '2026-12-18')
  assert.equal(h.adapter.stats.writes, 0)
  assert.equal((await h.current())?.editing?.proposal, undefined)
})

test('F07：依赖字段变化时先展示冲突，未决定前不写入；确认后可安全采用', async t => {
  const h = await createFormHarness(t)
  await h.capture('msg-dependency')
  h.adapter.patchValues({ startDate: '2026-12-15' })
  const proposed = await h.toolCall('form_propose', { changes: { budget: 200 } }, 'msg-dependency')
  assert.equal(proposed.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.deepEqual(view.conflicts, ['/startDate'])
  const blocked = await h.request('apply', { proposalId: view.proposalId })
  assert.equal(blocked.state, 'conflict')
  assert.deepEqual(blocked.conflicts, ['/startDate'])
  assert.equal(h.adapter.store.values.budget, 100)
  assert.equal(h.adapter.stats.writes, 0)
  const reviewed = await h.request('apply', {
    proposalId: view.proposalId, decision: 'use-proposal', reviewId: blocked.reviewId,
  })
  assert.equal(reviewed.state, 'applied')
  assert.equal(h.adapter.store.values.budget, 200)
  assert.equal(h.adapter.store.values.startDate, '2026-12-15')
  assert.equal(h.adapter.stats.writes, 1)
})

test('F08：缺失与 null 语义独立，数组重排后旧建议不静默写入', async t => {
  const h = await createFormHarness(t)
  assert.equal(Object.hasOwn(h.adapter.store.values, 'optionalText'), false)
  await h.capture('msg-null')
  const addNull = await h.toolCall('form_propose', { changes: { optionalText: null } }, 'msg-null')
  assert.equal(addNull.status, 'ok')
  let view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.deepEqual(view.items.find(item => item.path === '/optionalText')?.original, {
    path: '/optionalText', exists: false,
  })
  assert.deepEqual(view.items.find(item => item.path === '/optionalText')?.proposed, {
    path: '/optionalText', exists: true, value: null,
  })
  assert.equal((await h.request('apply', { proposalId: view.proposalId })).state, 'applied')
  assert.equal(h.adapter.store.values.optionalText, null)
  assert.deepEqual(validateExpected({ optionalText: null }, [{ path: '/optionalText', exists: false }]), ['/optionalText'])
  assert.deepEqual(validateExpected({}, [{ path: '/optionalText', exists: true, value: null }]), ['/optionalText'])
  assert.deepEqual(validateExpected({ optionalText: null }, [{ path: '/optionalText', exists: true, value: null }]), [])

  await h.capture('msg-remove-null')
  const removeNull = await h.toolCall('form_propose', {
    changes: [{ op: 'remove', path: '/optionalText' }],
  }, 'msg-remove-null')
  assert.equal(removeNull.status, 'ok')
  view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.deepEqual(view.items.find(item => item.path === '/optionalText')?.original, {
    path: '/optionalText', exists: true, value: null,
  })
  assert.equal((await h.request('apply', { proposalId: view.proposalId })).state, 'applied')
  assert.equal(Object.hasOwn(h.adapter.store.values, 'optionalText'), false)

  const beforeArray = cloneJson(h.adapter.store.values)
  const writesBeforeArray = h.adapter.stats.writes
  await h.capture('msg-array')
  const added = await h.toolCall('form_propose', {
    changes: [{ op: 'add', path: '/items/1', value: { id: 'c', label: '新成员', internal: '内部丙' } }],
  }, 'msg-array')
  assert.equal(added.status, 'ok')
  view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.ok(view.paths.includes('/items'))
  const items = h.adapter.store.values.items as JSONObject[]
  h.adapter.patchValues({ items: [items[1], items[0]] })
  const reordered = cloneJson(h.adapter.store.values)
  const blocked = await h.request('apply', { proposalId: view.proposalId })
  assert.equal(blocked.state, 'conflict')
  assert.deepEqual(blocked.conflicts, ['/items', '/items/1'])
  assert.deepEqual(h.adapter.store.values, reordered)
  assert.notDeepEqual(h.adapter.store.values, beforeArray)
  assert.equal(h.adapter.stats.writes, writesBeforeArray, '数组冲突不能发生写入')
})

test('字段投影与 Schema 只保留授权子树，数组占位与隐藏字段不泄露', () => {
  const values: JSONObject = {
    title: '标题',
    secret: 'HIDDEN',
    readOnly: 'READONLY',
    status: 'draft',
    profile: { name: '姓名', email: 'mail@example.com', secret: 'PROFILE-HIDDEN' },
    items: [{ id: 'a', label: '甲', internal: '内部', extra: 'EXTRA' }],
    tags: ['red'],
  }
  const readable = ['/title', '/profile/name', '/items/*/label', '/tags/*']
  assert.deepEqual(projectValues(values, readable), {
    title: '标题',
    profile: { name: '姓名' },
    items: [{ label: '甲' }],
    tags: ['red'],
  })
  const schema = schemaForFields(generalFormFields.fields, readable)
  const properties = schema.properties as Record<string, any>
  assert.deepEqual(Object.keys(properties).sort(), ['items', 'profile', 'tags', 'title'])
  assert.deepEqual(Object.keys(properties.profile.properties), ['name'])
  assert.deepEqual(Object.keys(properties.items.items.properties), ['label'])
  assert.doesNotMatch(JSON.stringify(schema), /HIDDEN|secret|internal|readOnly|status/)
})

test('F11：建议展示后撤销填写权限，采用时重新校验并拒绝写入', async t => {
  let allowActions = true
  const h = await createTicketFormHarness(t, {
    hostOptions: {
      policyFor: () => allowActions ? { tools: 'all' } : { tools: 'all', actions: [] },
    },
  })
  h.store.note = '待核实'
  h.store.decision = 'rejected'
  await h.capture('msg-f11')
  const result = await h.toolCall('form_propose', { changes: { note: '请核对新抬头' } }, 'msg-f11')
  assert.equal(result.status, 'ok')
  const view = (await h.current())?.editing?.proposal
  assert.ok(view)
  assert.equal(h.store.note, '待核实')

  allowActions = false
  await assert.rejects(
    h.request('apply', { proposalId: view.proposalId }),
    /建议已失效|权限|变化|重新/,
  )
  assert.equal(h.store.note, '待核实')
  assert.equal(h.store.decision, 'rejected')
  assert.equal(h.adapter.describe().suggestible.includes('/note'), true, '适配器自身仍声明可建议')
  const after = await h.current()
  assert.equal(after?.editing?.proposal, undefined)
  assert.deepEqual(after?.editing?.descriptor?.suggestible, [])
  assert.equal((await h.toolCall('form_propose', { changes: { note: '再次尝试' } }, 'msg-f11')).status, 'error')
})

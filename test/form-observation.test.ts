import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, PROTOCOL_VERSION } from '../src/index.ts'
import {
  applyPatch, extractLeafPaths, getAtPath, normalizeFormChanges, parsePointer, projectValues,
} from '../src/form/core.ts'
import { createFormSessionClient } from '../src/form/browser.ts'
import { createFormHarness, generalReadable, waitFor } from './support/form.ts'
import { withTimeout } from './support/hello.ts'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(ok => { resolve = ok })
  return { promise, resolve }
}

function visibleValues(text: string) {
  const line = text.split('\n').find(item => item.startsWith('当前值：'))
  assert.ok(line, '提示词应包含当前值')
  return JSON.parse(line.slice('当前值：'.length))
}

test('F01：不接入任何可选事件也能读取完整授权值，包含未提交输入和未变字段', async t => {
  const h = await createFormHarness(t)
  assert.equal((await h.current())?.editing?.ready, true)
  h.adapter.patchValues({
    note: '尚未提交的备注',
    profile: { name: '李四', email: 'li@example.com', secret: 'PROFILE-SECRET-2' },
    items: [
      { id: 'a', label: '已改标签', internal: '内部甲' },
      { id: 'b', label: '成员乙', internal: '内部乙' },
    ],
  })
  await h.capture('msg-f01')
  const text = h.runtime.formPromptFor(h.sessionId, { messageId: 'msg-f01' })
  assert.deepEqual(visibleValues(text), projectValues(h.adapter.store.values, generalReadable))
  assert.equal(visibleValues(text).note, '尚未提交的备注')
  assert.deepEqual(visibleValues(text).items[0], { id: 'a', label: '已改标签', internal: '内部甲' })
  assert.match(text, /原始标题/)
  assert.doesNotMatch(text, /TOP-SECRET|PROFILE-SECRET|"secret"/)
})

test('F02：快照彼此隔离，反序返回不会用最新值替换旧依据，主动重读不替换旧建议依据', async t => {
  let delayTitle = false
  const titleGate = deferred()
  let titleStarted = false
  const h = await createFormHarness(t, {
    adapter: {
      async beforeValidate(changes) {
        if (changes[0]?.path === '/title' && delayTitle) {
          titleStarted = true
          await titleGate.promise
        }
      },
    },
  })
  h.adapter.patchValues({ note: 'A' })
  await h.capture('msg-first')
  h.adapter.patchValues({ note: 'B' })
  await h.capture('msg-second')
  h.adapter.patchValues({ note: 'C' })

  assert.match(h.runtime.formPromptFor(h.sessionId, { messageId: 'msg-first' }), /"note":"A"/)
  assert.match(h.runtime.formPromptFor(h.sessionId, { messageId: 'msg-second' }), /"note":"B"/)
  assert.doesNotMatch(h.runtime.formPromptFor(h.sessionId, { messageId: 'msg-second' }), /"note":"C"/)

  delayTitle = true
  const older = h.toolCall('form_propose', { changes: { title: '旧调用结果' } }, 'msg-first')
  await waitFor(() => titleStarted, '先发起的建议进入校验')
  delayTitle = false
  const newer = await h.toolCall('form_propose', { changes: { title: '新调用结果' } }, 'msg-second')
  assert.equal(newer.status, 'ok')
  titleGate.resolve()
  const late = await older
  assert.equal(late.status, 'error')
  assert.equal(late.code, CODES.staleWorkspace)

  const proposal = (await h.current())?.editing?.proposal
  assert.ok(proposal)
  assert.deepEqual(
    proposal.items.find(item => item.path === '/title')?.original,
    { path: '/title', exists: true, value: '原始标题' },
  )
  assert.equal((await h.current())?.editing?.proposal?.proposalId, proposal.proposalId)

  const noteProposal = await h.toolCall('form_propose', { changes: { note: '建议备注' } }, 'msg-second')
  assert.equal(noteProposal.status, 'ok')
  const noteView = (await h.current())?.editing?.proposal
  assert.ok(noteView)
  assert.deepEqual(noteView.items.find(item => item.path === '/note')?.original, {
    path: '/note', exists: true, value: 'B',
  })
  h.adapter.patchValues({ note: 'D' })
  const reread = await h.toolCall('form_get_values', {}, 'msg-second')
  assert.equal(reread.status, 'ok')
  assert.equal(reread.data.note, 'D')
  assert.equal((await h.current())?.editing?.proposal?.proposalId, noteView.proposalId)
  assert.deepEqual(noteView.items.find(item => item.path === '/note')?.original, {
    path: '/note', exists: true, value: 'B',
  })
  const conflict = await h.request('apply', { proposalId: noteView.proposalId })
  assert.equal(conflict.state, 'conflict')
  assert.deepEqual(conflict.conflicts, ['/note'])
  assert.equal(h.adapter.store.values.note, 'D')
})

test('F12：未就绪、断连、超时或取消时明确失败，不返回空对象或旧值', async t => {
  const unready = createFormSessionClient('s-unready')
  assert.equal(await unready.capture('msg-no-active'), null)
  const event = {
    sessionId: 's-unready', surface: 'general.form',
    form: { editing: { supported: true, ready: false }, instanceId: 'instance-1' },
  }
  unready.observe(event)
  assert.ok(unready.formMountFor(event))
  await assert.rejects(unready.capture('msg-unready'), /尚未就绪/)
  unready.dispose()
  assert.equal(await createFormSessionClient('s-empty').capture('msg-empty'), null)

  let pendingRead = false
  const release = deferred()
  const h = await createFormHarness(t, {
    formTimeoutMs: 25,
    adapter: {
      beforeRead() {
        pendingRead = true
        return release.promise
      },
    },
  })
  await assert.rejects(
    withTimeout(h.runtime.agentFor(h.ref).getValues(), 1000, '读取应在超时后失败'),
    (error: any) => error.code === CODES.formUnavailable && /超时/.test(error.message),
  )
  assert.equal(await h.toolCall('form_get_values', {}, 'msg-timeout').then(result => result.status), 'error')
  release.resolve()
  await waitFor(() => pendingRead, '读取被调用')
  await h.disconnect()
  await assert.rejects(
    h.runtime.agentFor(h.ref).getValues(),
    (error: any) => [CODES.formUnavailable, CODES.staleWorkspace].includes(error.code),
  )
  const offline = await h.toolCall('form_get_values', {}, 'msg-offline')
  assert.equal(offline.status, 'error')
  assert.equal(offline.data, null)
})

test('F12：读取过程中断开会取消等待，不以空对象或旧快照继续', async t => {
  const started = deferred()
  let waiting = false
  const never = new Promise<void>(() => undefined)
  const h = await createFormHarness(t, {
    formTimeoutMs: 5000,
    adapter: {
      beforeRead() {
        waiting = true
        started.resolve()
        return never
      },
    },
  })
  const reading = h.runtime.agentFor(h.ref).getValues()
  await started.promise
  assert.equal(waiting, true)
  await h.disconnect()
  await assert.rejects(reading, (error: any) =>
    [CODES.formUnavailable, CODES.staleWorkspace].includes(error.code))
  assert.equal((await h.current())?.editing?.ready, false)
})

test('显式引用只消费一次，普通消息与预览不注入或消费', async t => {
  const h = await createFormHarness(t)
  h.adapter.patchValues({ note: '引用时的值' })
  const armed = await h.client.reference()
  assert.equal(armed?.armed, true)
  assert.equal(h.runtime.formPromptFor(h.sessionId), '')
  assert.equal(h.runtime.formPromptFor(h.sessionId, { messageId: 'ordinary-before' }), '')

  const preview = h.runtime.promptSections()
    .sort((left, right) => left.order - right.order)
    .map(section => section.text({ sessionId: h.sessionId, messageId: 'preview-message' }))
    .filter(Boolean).join('\n\n')
  assert.doesNotMatch(preview, /当前表单快照/)
  assert.equal(await h.runtime.consumeFormReference(h.sessionId, 'reference-once'), true)
  const injected = h.runtime.formPromptFor(h.sessionId, { messageId: 'reference-once' })
  assert.match(injected, /当前表单快照/)
  assert.match(injected, /引用时的值/)
  assert.equal(await h.runtime.consumeFormReference(h.sessionId, 'reference-twice'), false)
  assert.equal(h.runtime.formPromptFor(h.sessionId, { messageId: 'ordinary-after' }), '')
  assert.equal(await h.runtime.consumeFormReference(h.sessionId, 'ordinary-after'), false)

  h.adapter.patchValues({ note: '断线前的新值' })
  await h.client.reference()
  await h.disconnect()
  assert.equal(await h.runtime.consumeFormReference(h.sessionId, 'reference-after-disconnect'), false)
  await assert.rejects(h.runtime.captureFormForMessage(h.sessionId, 'capture-offline'), /连接|绑定|就绪/)
})

test('JSON Pointer 支持 ~0/~1 转义并拒绝非法路径与操作', () => {
  const raw = { 'a/b': { '~key': 1 }, list: ['first'] }
  assert.deepEqual(parsePointer('/a~1b/~0key'), ['a/b', '~key'])
  assert.deepEqual(parsePointer('/a~01'), ['a~1'])
  assert.deepEqual(getAtPath(raw, '/a~1b/~0key'), { exists: true, value: 1 })
  assert.deepEqual(extractLeafPaths(raw), ['/a~1b/~0key', '/list/0'])
  const patched = applyPatch(raw, [
    { op: 'replace', path: '/a~1b/~0key', value: 2 },
    { op: 'add', path: '/list/-', value: 'second' },
  ])
  assert.equal((patched['a/b'] as Record<string, number>)['~key'], 2)
  assert.deepEqual(patched.list, ['first', 'second'])
  assert.throws(() => parsePointer('missing-slash'), /必须以 \/ 开头/)
  assert.throws(() => parsePointer('/bad~2path'), /无效转义/)
  assert.throws(() => parsePointer('/trailing~'), /无效转义/)
  assert.throws(() => normalizeFormChanges([{ op: 'replace', path: '/bad~x', value: 1 }]), /无效转义/)
  assert.throws(() => normalizeFormChanges({}), /不能为空/)
  assert.throws(() => normalizeFormChanges([{ op: 'move', path: '/list', value: [] } as any]), /只支持/)
  assert.throws(() => normalizeFormChanges([{ op: 'remove', path: '/list/0', value: 'first' }]), /不能携带 value/)
  assert.throws(() => applyPatch(raw, [{ op: 'replace', path: '/missing', value: 1 }]), /目标不存在/)
  assert.notEqual(PROTOCOL_VERSION, undefined)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { createMockTickets } from '../workspace/mock-tickets.ts'

const actor = { actorId: 'alice' }
const ticketId = 'T-1001'
const taskId = 'triage-' + ticketId
const material = { decision: 'accepted', note: '已核实' } as const

async function openTask(now = Date.now) {
  const { tickets, tasks } = createMockTickets(actor.actorId, now)
  const { entryRef } = await tasks.detail(taskId)
  const read = () => tickets.read(ticketId, { ...actor, entryRef })
  const before = await read()
  const scope = {
    ...actor, targetRef: before.binding.targetRef, expectedRevision: before.binding.revision,
    actionId: 'triage', submissionId: 'triage-1',
  }
  return { tickets, tasks, read, before, scope, entryRef }
}

test('直接保存备注无需待办，同一请求重试不重复写入，旧版本的新提交冲突', async () => {
  const { tickets } = createMockTickets(actor.actorId)
  const { binding } = await tickets.read(ticketId, actor)
  const scope = {
    ...actor, targetRef: binding.targetRef, expectedRevision: binding.revision,
    actionId: 'addNote', submissionId: 'note-1',
  }
  const input = { note: '补充资料' }
  const receipt = await tickets.write(input, scope)
  assert.equal(receipt.state, 'committed')
  assert.deepEqual(await tickets.write(input, scope), receipt)
  assert.equal((await tickets.write({ note: '替换' }, scope)).state, 'rejected')
  assert.equal((await tickets.write(input, { ...scope, submissionId: 'note-2' })).state, 'conflict')
  const after = await tickets.read(ticketId, actor)
  assert.notEqual(after.binding.revision, binding.revision)
  assert.deepEqual(after.data.notes, [input.note])
  assert.equal(after.data.state, 'pending')
})

test('同一工单的直接入口与待办共享数据，各自校验入口和动作', async () => {
  const { tickets, tasks, before, scope, entryRef, read } = await openTask()
  const direct = await tickets.read(ticketId, actor)
  assert.deepEqual(direct.data, before.data)
  assert.notEqual(direct.binding.targetRef, scope.targetRef)
  assert.deepEqual(direct.binding.offers.map(offer => offer.actionId), ['addNote'])
  assert.deepEqual(before.binding.offers.map(offer => offer.actionId), ['addNote', 'triage'])
  await assert.rejects(tasks.detail('unknown'), { code: 'unknown-task' })
  await assert.rejects(tickets.read('T-1002', { ...actor, entryRef }), { code: 'no-ticket' })
  await assert.rejects(tickets.read(ticketId, { ...actor, entryRef: 'unknown' }), { code: 'no-ticket' })
  assert.equal((await tickets.write(material, { ...scope, targetRef: direct.binding.targetRef })).state, 'rejected')
  assert.equal((await tickets.write({ note: '越权' }, { ...scope, actionId: 'unknown' })).state, 'rejected')
  assert.deepEqual(await read(), before)
})

test('预览不改变工单，确认后分诊和备注一起生效，办结后两个入口均不可写', async () => {
  const { tickets, tasks, before, scope, read } = await openTask()
  const queue = await tasks.list()
  assert.ok(queue.some(task => task.id === taskId))
  const preview = await tickets.write(material, scope)
  assert.equal(preview.state, 'pending')
  assert.deepEqual(await read(), before)
  assert.deepEqual(await tasks.list(), queue)
  const confirmed = { ...scope, credential: preview.credential }
  const receipt = await tickets.write(material, confirmed)
  assert.equal(receipt.state, 'committed')
  assert.deepEqual(await tickets.write(material, confirmed), receipt)
  assert.deepEqual(await tasks.list(), queue.filter(task => task.id !== taskId))
  assert.equal((await tasks.detail(taskId)).state, 'completed')
  const after = await read()
  assert.notEqual(after.binding.revision, scope.expectedRevision)
  assert.deepEqual(after.data, { ...before.data, state: material.decision, notes: [material.note] })
  assert.deepEqual(after.binding.offers, [])
  const direct = await tickets.read(ticketId, actor)
  assert.deepEqual(direct.data, after.data)
  assert.deepEqual(direct.binding.offers, [])
})

test('到达确认的过期时刻即拒绝提交，工单和待办保持原状', async () => {
  let now = Date.now()
  const { tickets, tasks, before, scope, read } = await openTask(() => now)
  const preview = await tickets.write(material, scope)
  assert.equal(preview.state, 'pending')
  assert.ok(preview.expiresAt !== undefined && preview.expiresAt > now)
  now = preview.expiresAt
  const result = await tickets.write(material, { ...scope, credential: preview.credential })
  assert.equal(result.state, 'rejected')
  assert.deepEqual(await read(), before)
  assert.equal((await tasks.detail(taskId)).state, 'pending')
})

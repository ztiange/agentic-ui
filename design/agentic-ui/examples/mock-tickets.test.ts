import assert from 'node:assert/strict'
import test from 'node:test'
import { mockTickets } from './mock-tickets.ts'
import type { TaskService } from './task-service.ts'

async function prepare(service: TaskService) {
  const [task] = await service.list()
  const { revision, actions } = await service.detail(task.id)
  const request = {
    taskId: task.id, expectedRevision: revision, action: actions[0].action,
    input: { decision: 'accept', note: '请检查驱动' },
  }
  const preview = await service.execute(request)
  assert.equal(preview.ok, false)
  assert.equal(preview.confirmation.summary.note, request.input.note)
  return { ...request, credential: preview.confirmation.credential }
}

test('预览不办结，确认后从待办消失，重复执行失败', async () => {
  const { service } = mockTickets()
  const request = await prepare(service)
  assert.equal((await service.detail(request.taskId)).revision, request.expectedRevision)
  assert.equal((await service.execute(request)).ok, true)
  assert.deepEqual(await service.list(), [])
  const after = await service.detail(request.taskId)
  assert.deepEqual(after.actions, [])
  assert.equal(after.facts.decision, 'accept')
  await assert.rejects(service.execute(request), /action-not-offered/)
})

test('状态仍为 open 时收回说明编辑权，旧确认和越权输入都被拒绝', async () => {
  const { service, restrictNote } = mockTickets()
  const request = await prepare(service)
  restrictNote()
  await assert.rejects(service.execute(request), /stale-task/)
  const latest = await service.detail(request.taskId)
  assert.equal(latest.task.status, 'open')
  assert.deepEqual(latest.actions[0].writable, ['decision'])
  const retry = { ...request, expectedRevision: latest.revision, credential: undefined }
  await assert.rejects(service.execute(retry), /bad-material/)
  assert.equal((await service.execute({ ...retry, input: { decision: 'reject' } })).ok, false)
})

test('替换材料、使用过期凭据、伪造任务或动作均不写入', async () => {
  let time = 0
  const { service } = mockTickets(() => time)
  const request = await prepare(service)
  await assert.rejects(service.execute({ ...request, input: { decision: 'reject' } }), /confirmation-invalid/)
  await assert.rejects(service.execute(request), /confirmation-invalid/)
  const expired = await prepare(service)
  time += 60_000
  await assert.rejects(service.execute(expired), /confirmation-invalid/)
  await assert.rejects(service.execute({ ...request, taskId: 'other' }), /not-found/)
  await assert.rejects(service.execute({ ...request, action: 'other' }), /action-not-offered/)
  assert.equal((await service.list()).length, 1)
})

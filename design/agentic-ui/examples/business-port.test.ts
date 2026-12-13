import assert from 'node:assert/strict'
import test from 'node:test'
import { mockTicket, type BusinessPort } from './business-port.ts'
import { mockTickets } from './mock-tickets.ts'
import { triageDriver } from './task-service.ts'

// 同一个插件只需要事实和动作，不检查入口来源。
async function ticketView(port: BusinessPort) {
  const { facts, actions } = await port.read()
  return {
    view: 'TicketView', id: facts.ticketId, description: facts.description,
    forms: actions.map(item => item.action),
  }
}

test('直接打开工单即可提交备注，整个过程无需任务服务', async () => {
  const direct = mockTicket()
  const { revision } = await direct.read()
  const request = { action: 'addNote', expectedRevision: revision, input: { note: '已检查网络' } }
  assert.ok(direct.execute)
  assert.equal((await direct.execute(request)).ok, true)
  assert.deepEqual((await direct.read()).facts.notes, ['已检查网络'])
  await assert.rejects(direct.execute(request), /stale-interaction/)
})

test('同一工单可从两个入口打开，分诊和备注的权限不互相继承', async () => {
  const direct = mockTicket()
  const { service } = mockTickets()
  const [task] = await service.list()
  const work = triageDriver(service, task.id)
  const { forms, ...view } = await ticketView(direct)
  assert.deepEqual(forms, ['addNote'])
  assert.deepEqual(await ticketView(work), { ...view, forms: ['triage'] })
  assert.ok(direct.execute && work.execute)
  const request = {
    expectedRevision: (await work.read()).revision,
    action: 'triage', input: { decision: 'accept' },
  }
  await assert.rejects(direct.execute(request), /action-not-offered/)
  await assert.rejects(work.execute({ ...request, action: 'addNote' }), /action-not-offered/)
  const preview = await work.execute(request)
  assert.equal(preview.ok, false)
  await work.execute({ ...request, credential: preview.confirmation.credential })
  assert.deepEqual((await ticketView(work)).forms, [])
  assert.deepEqual((await ticketView(direct)).forms, ['addNote'])
})

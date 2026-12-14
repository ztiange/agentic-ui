import test from 'node:test'
import assert from 'node:assert/strict'
import { app, confirmable } from './support/runtime.ts'
import { queryOutput } from '../capabilities/ticket-query/schema.ts'

test('查询与办理共享队列，六张工单都能打开，确认分诊后再查不再返回该工单', async t => {
  const a = app(t)
  const { ref: { sessionId } } = await a.free()
  const search = async () => queryOutput.parse((await a.host.callTool('tickets_query', { days: 30 }, sessionId)).data)
  const page = await search()
  assert.equal(page.rows.length, 6)
  for (const row of page.rows) {
    const result = await a.host.callTool('ticket_open', { ticketId: row.id }, sessionId)
    assert.equal(result.data.id, row.id)
    assert.equal(result.data.title, row.title)
  }
  const { ws } = await a.task('triage-T-1001')
  const confirmationId = await confirmable(ws)
  assert.equal((await search()).totalCount, 6)
  assert.equal((await ws.confirm(confirmationId)).state, 'committed')
  const after = await search()
  assert.equal(after.totalCount, 5)
  assert.ok(!after.rows.some(row => row.id === 'T-1001'))
})

test('查询限定在服务端身份，忽略无效筛选值，不向模型暴露绑定或备注', async t => {
  const a = app(t)
  const { ref } = await a.free()
  const query = a.domain.applications.flatMap(app => app.capabilities)
    .find(cap => cap.id === 'ticket-query')!.tools[0]
  await assert.rejects(async () => query.resolver.resolve({}, { actorId: 'other' }), /无权查询/)
  const result = await a.host.callTool(query.id, { days: 400, category: 'xxx' }, ref.sessionId)
  const data = queryOutput.parse(result.data)
  assert.equal(data.appliedDays, 7)
  assert.equal(data.appliedCategory, '全部')
  assert.equal(data.rows.length, 3)
  assert.doesNotMatch(JSON.stringify(result), /entryRef|targetRef|notes|credential/)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { INVARIANTS, verifyInvariants } from '../src/index.ts'
import { app, open } from './support/runtime.ts'

test('接入自检条目 ID 唯一且均有可执行断言', () => {
  assert.equal(new Set(INVARIANTS.map(item => item.id)).size, INVARIANTS.length)
  for (const item of INVARIANTS) {
    assert.ok(item.title)
    assert.equal(typeof item.verify, 'function')
  }
})

for (const entry of ['任务', '普通']) test('接入自检 · ' + entry, async t => {
  const a = app(t)
  const { ref } = entry === '普通' ? await a.free() : await a.task()
  const fixture = {
    session: ref, call: entry === '普通' ? open : { ...open, args: {} },
    surface: 'ticket.detail', expected: { id: 'T-1001' }, suggestion: { note: '建议' },
    readRevision: async () => {
      const tool = a.domain.applications.flatMap(app => app.capabilities).find(capability => capability.id === 'tickets')!.tools[0]
      return (await tool.resolver.resolve(open.args, { actorId: 'E1001' })).binding!.revision
    },
  }
  const result = await verifyInvariants(a.runtime, fixture)
  assert.equal(result.ok, true, JSON.stringify(result.results))
  assert.equal(result.results.length, INVARIANTS.length)
  const bad = await verifyInvariants(a.runtime, { ...fixture, expected: { id: 'T-1002' } })
  assert.equal(bad.ok, false)
  assert.deepEqual(bad.results.filter(r => !r.ok).map(r => r.id), ['target'])
})

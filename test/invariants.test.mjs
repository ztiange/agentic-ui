// @ts-check
/**
 * 不变量检查器的自检：样例域必须满足全部契约不变量；领域违约时检查器必须查得出来。
 *
 * 后半句同样重要 —— 一个永远报「通过」的检查器等于没有检查。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { INVARIANTS, verifyInvariants } from '../src/index.mjs'
import { startHello } from './support/hello.mjs'

test('样例域满足全部契约不变量（11 条）', async () => {
  // 1. 按契约装配样例域并起服务
  const app = await startHello()
  try {
    // 2. 跑一遍不变量
    const report = await verifyInvariants(app.host, app.fixture)
    // 3. 逐条检查：任何一条不成立都要说清是哪条、为什么
    for (const result of report.results) {
      assert.equal(result.ok, true, `不变量 ${result.id}（${result.title}）不成立：${result.detail}`)
    }
    assert.equal(report.ok, true)
    assert.equal(report.results.length, INVARIANTS.length)
  } finally {
    await app.stop()
  }
})

test('不变量清单本身是完整的：id 唯一，每条都有标题、断言与可执行的检查', () => {
  const ids = INVARIANTS.map((invariant) => invariant.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const invariant of INVARIANTS) {
    assert.ok(invariant.title.length > 0, `${invariant.id} 缺标题`)
    assert.ok(invariant.statement.length > 0, `${invariant.id} 缺断言`)
    assert.equal(typeof invariant.verify, 'function', `${invariant.id} 没有可执行的检查`)
  }
  assert.deepEqual(ids, [
    'protocol-handshake',
    'tool-surface-parity',
    'no-write-tool',
    'open-is-navigation',
    'draft-is-local',
    'unknown-surface-rejected',
    'draft-shape-enforced',
    'confirm-credential',
    'target-must-be-bound',
    'scope-fail-closed',
    'navigate-idempotent',
  ])
})

test('领域违约时检查器查得出来：任务面解析到别的任务', async () => {
  // 1. 装配一个「任务面导航到别的任务」的领域：框架必须拦住它
  const app = await startHello({
    patchAdapter: (adapter) => ({
      ...adapter,
      resolveTarget: async () => ({
        kind: 'task',
        taskId: 'triage:T-9999',
        objectType: 'ticket',
        objectId: 'T-9999',
      }),
    }),
  })
  try {
    // 2. 跑一遍不变量
    const report = await verifyInvariants(app.host, app.fixture)
    // 3. 打开这条不变量必须不成立，且原因是「不能打开会话绑定的任务」
    assert.equal(report.ok, false)
    const open = report.results.find((result) => result.id === 'open-is-navigation')
    assert.equal(open?.ok, false)
    assert.match(String(open?.detail), /task-not-bound/)
    // 4. 与打开无关的不变量仍应通过：检查器是逐条判定，不是整体崩掉
    const handshake = report.results.find((result) => result.id === 'protocol-handshake')
    assert.equal(handshake?.ok, true, `握手不该受牵连：${String(handshake?.detail)}`)
    const draft = report.results.find((result) => result.id === 'draft-is-local')
    assert.equal(draft?.ok, true, `推草稿不经过导航目标解析：${String(draft?.detail)}`)
  } finally {
    await app.stop()
  }
})

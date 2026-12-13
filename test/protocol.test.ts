import test from 'node:test'
import assert from 'node:assert/strict'
import { AgenticError, CODES, PROTOCOL_VERSION, ROUTE_PATHS, routesOf,
  IMPLEMENTED_EVENT_KINDS, NAVIGATION_STATUS, correlationId } from '../src/index.ts'

test('工作区协议为 v4，任务导航独立于运行时', () => {
  assert.equal(PROTOCOL_VERSION, 4)
  assert.deepEqual(Object.values(ROUTE_PATHS), ['status', 'surfaces', 'events', 'navigate/ack',
    'selection', 'workspace', 'edit', 'proposals/settle', 'submit', 'confirm', 'back', 'discard'])
})

test('路由前缀不会引入重复斜线', () => {
  for (const prefix of ['/demo', '/demo/']) {
    assert.deepEqual(Object.values(routesOf(prefix)), Object.values(ROUTE_PATHS).map(p => '/demo/' + p))
  }
})

test('工作区的事件类型', () => {
  assert.deepEqual(IMPLEMENTED_EVENT_KINDS, ['navigate', 'selection-changed', 'proposal',
    'proposal-settled', 'workspace-changed', 'committed', 'session-focus'])
})

test('导航回执只有四种合法结局', () => {
  assert.deepEqual([...NAVIGATION_STATUS], ['applied', 'inactive', 'unavailable', 'conflict'])
})

test('AgenticError 带 HTTP 状态、稳定 code 与附加数据（默认 null）', () => {
  const error = new AgenticError(409, CODES.staleWorkspace, '请重新打开表单', { taskId: 'x' })
  assert.equal(error instanceof Error, true)
  assert.equal(error.name, 'AgenticError')
  assert.equal(error.status, 409)
  assert.equal(error.code, 'stale-workspace')
  assert.equal(error.message, '请重新打开表单')
  assert.deepEqual(error.data, { taskId: 'x' })
  assert.equal(new AgenticError(400, CODES.badRequest, '缺参数').data, null)
})

test('错误码互不重名，且都是 kebab-case', () => {
  const values = Object.values(CODES)
  assert.equal(new Set(values).size, values.length, '错误码重名会让调用方判断错分支')
  for (const value of values) assert.match(value, /^[a-z]+(?:-[a-z]+)*$/)
})

test('correlationId 带前缀且不重复', () => {
  const ids = new Set(Array.from({ length: 500 }, () => correlationId('nav')))
  assert.equal(ids.size, 500)
  for (const id of ids) assert.match(id, /^nav-/)
})

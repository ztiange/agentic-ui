// @ts-check
/**
 * 线协议 v1 的契约测试：路由表、事件名、导航回执、保留能力与错误码。
 *
 * 这些是框架与 UI、框架与宿主之间的约定；改了形状就必须改这里。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AgenticError,
  CODES,
  EVENTS,
  IMPLEMENTED_EVENT_KINDS,
  NAVIGATION_STATUS,
  PROTOCOL_VERSION,
  RESERVED,
  ROUTE_PATHS,
  correlationId,
  isReservedKind,
  routesOf,
} from '../src/index.mjs'

test('协议版本是 2；握手与版本头都用同一个常量', () => {
  assert.equal(PROTOCOL_VERSION, 2)
})

test('路由表按 prefix 拼出完整路径，任务 id 做百分号编码', () => {
  const routes = routesOf('/agentic/')
  assert.equal(routes.status, '/agentic/status')
  assert.equal(routes.surfaces, '/agentic/surfaces')
  assert.equal(routes.tasks, '/agentic/tasks')
  assert.equal(routes.select, '/agentic/select')
  assert.equal(routes.bind, '/agentic/bind')
  assert.equal(routes.bindings, '/agentic/bindings')
  assert.equal(routes.events, '/agentic/events')
  assert.equal(routes.navigateAck, '/agentic/navigate/ack')
  assert.equal(routes.proposalsSettle, '/agentic/proposals/settle')
  assert.equal(routes.confirm, '/agentic/confirm')
  assert.equal(routes.selection, '/agentic/selection')
  // 任务 id 是不透明字符串：可能带冒号、斜杠等，必须编码后才上路
  assert.equal(routes.taskDetail('triage:T-1001'), '/agentic/tasks/triage%3AT-1001')
  assert.equal(routes.taskDetail('a/b'), '/agentic/tasks/a%2Fb')
})

test('固定路由表与 routesOf 拼出来的路径一一对应', () => {
  const routes = /** @type {Record<string, any>} */ (routesOf('/agentic'))
  for (const [key, path] of Object.entries(ROUTE_PATHS)) {
    assert.equal(routes[key], `/agentic/${path}`)
  }
})

test('保留能力不出现在已实现事件里', () => {
  const implemented = /** @type {readonly string[]} */ (IMPLEMENTED_EVENT_KINDS)
  for (const kind of Object.values(RESERVED)) {
    assert.equal(isReservedKind(kind), true, `${kind} 应被识别为保留能力`)
    assert.equal(
      implemented.includes(kind),
      false,
      `${kind} 还没实现，不该出现在已实现事件里：设计里写过不等于代码里存在`,
    )
  }
  for (const kind of implemented) {
    assert.equal(isReservedKind(kind), false)
  }
})

test('已实现事件只有五种，且名字稳定', () => {
  assert.deepEqual([...IMPLEMENTED_EVENT_KINDS], ['navigate', 'proposal', 'proposal-settled', 'task-changed', 'selection-changed'])
  assert.equal(EVENTS.navigate, 'navigate')
  assert.equal(EVENTS.proposal, 'proposal')
  assert.equal(EVENTS.proposalSettled, 'proposal-settled')
  assert.equal(EVENTS.taskChanged, 'task-changed')
  assert.equal(EVENTS.selection, 'selection-changed')
})

test('导航回执只有四种合法结局', () => {
  assert.deepEqual([...NAVIGATION_STATUS], ['applied', 'inactive', 'unavailable', 'conflict'])
})

test('AgenticError 带 HTTP 状态、稳定 code 与附加数据（默认 null）', () => {
  const error = new AgenticError(409, CODES.taskNotBound, '不能跨任务落锤', { taskId: 'x' })
  assert.equal(error instanceof Error, true)
  assert.equal(error.name, 'AgenticError')
  assert.equal(error.status, 409)
  assert.equal(error.code, 'task-not-bound')
  assert.equal(error.message, '不能跨任务落锤')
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

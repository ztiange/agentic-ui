/**
 * 样例域端到端：按协议走一遍「握手 → 清单 → 选中任务 → 打开 → 推草稿 → 落锤两段式」。
 *
 * 断言只看**可观察结果**：HTTP 响应、推给 UI 的事件、提示段、后端事实。
 * 不去断言框架内部怎么实现的 —— 那是单元测试的事。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, PROTOCOL_VERSION } from '../src/index.ts'
import { WORKSPACE, callJson, readSseEvent, startHello, withTimeout } from './support/hello.ts'

/**
 * 按协议选中任务，返回这条会话。
 */
async function selectTask(app: Awaited<ReturnType<typeof startHello>>, taskId: string) {
  const response = await callJson(app.url, app.host.routes.select, { method: 'POST', body: { taskId } })
  assert.equal(response.status, 200, `选中任务失败：${JSON.stringify(response.body)}`)
  return response.body
}

test('握手：协议版本、就绪状态与身份', async () => {
  // 1. 起服务
  const app = await startHello()
  try {
    // 2. 握手
    const status = await callJson(app.url, app.host.routes.status)
    // 3. 检查：版本、就绪与身份都如实回
    assert.equal(status.status, 200)
    assert.equal(status.body.protocolVersion, PROTOCOL_VERSION)
    assert.equal(status.body.ready, true)
    assert.equal(status.body.namespace, 'hello')
    assert.equal(status.body.surfaceCount, 4)
    assert.equal(status.body.identity.accountId, 'E1001')
    assert.equal(status.body.workspace.configured, true)
  } finally {
    await app.stop()
  }
})

test('清单与登记：UI 读到的就是登记与后端事实，没有第二套', async () => {
  // 1. 起服务
  const app = await startHello()
  try {
    // 2. 读登记与任务清单
    const surfaces = await callJson(app.url, `${app.host.routes.surfaces}?sessionId=${encodeURIComponent(app.unboundSessionId)}`)
    const tasks = await callJson(app.url, app.host.routes.tasks)
    // 3. 检查：登记原样给出；任务 id 是不透明字符串，且与办理对象 id 不同
    const registered =  (surfaces.body.surfaces as any[])
    assert.deepEqual(
      registered.map((surface) => surface.id),
      ['ticket.triage', 'ticket.board', 'ticket.detail', 'ticket.labels'],
    )
    const triage = registered.find((surface) => surface.id === 'ticket.triage')
    assert.deepEqual(triage.draft.required, ['action'])
    assert.deepEqual(triage.draft, app.host.surfaces[0].draft, '回给 UI 的登记应与 host 手里是同一份')

    const items =  (tasks.body.items as any[])
    assert.deepEqual(
      items.map((task) => task.id),
      ['triage:T-1001', 'triage:T-1002'],
    )
    assert.equal(items[0].target.id, 'T-1001')
    assert.equal(items[0].type, 'ticket.triage')
  } finally {
    await app.stop()
  }
})

test('选中任务：建绑定与默认会话；重复选中收敛到同一条', async () => {
  // 1. 起服务
  const app = await startHello()
  try {
    // 2. 选中同一条任务两次
    const first = await selectTask(app, app.fixture.taskId)
    const second = await selectTask(app, app.fixture.taskId)
    // 3. 检查：第一次建、第二次不建；默认会话与指纹不变
    assert.equal(first.created, true)
    assert.equal(first.binding.taskId, 'triage:T-1001')
    assert.equal(first.binding.fingerprint, 'ticket.triage|ticket|T-1001|open|2026-12-10T09:00:00.000Z')
    assert.equal(second.created, false)
    assert.equal(second.sessionId, first.sessionId)
    assert.equal(app.host.bindingCount(), 1)
  } finally {
    await app.stop()
  }
})

test('提示段：绑定会话带任务上下文与读取时点；未绑定会话不带', async () => {
  // 1. 起服务并选中任务
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    // 2. 分别渲染绑定与未绑定会话的提示段
    const bound = app.port.renderPrompt(selected.sessionId)
    const unbound = app.port.renderPrompt(app.unboundSessionId)
    // 3. 检查：绑定会话带任务 id、办理对象、事实与读取时点；未绑定会话没有任务上下文
    assert.match(bound, /当前任务（界面绑定，不是从对话里猜的）/)
    assert.match(bound, /triage:T-1001/)
    assert.match(bound, /办理对象：ticket T-1001/)
    assert.match(bound, /读取于/)
    assert.match(bound, /上次读取/)
    assert.match(bound, /hello_ui_ticket_triage/, '界面工具清单段也要在')
    assert.equal(unbound.includes('当前任务（界面绑定'), false, '菜单页会话不该带着上一条任务的上下文')
    assert.match(unbound, /hello_ui_ticket_triage/)
  } finally {
    await app.stop()
  }
})

test('打开只导航：模型工具 → navigate 事件 → 界面回执，零业务写', async () => {
  // 1. 起服务并选中任务，记下后端事实
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    const ticket = app.domain.backend.tickets[0]
    const executeBefore = app.domain.calls.execute()
    // 2. 模型调界面工具（不带草稿）
    const result = await app.port.callTool('hello_ui_ticket_triage', {}, selected.sessionId)
    // 3. 检查：只推一条 navigate、带 commandId；后端事实与 execute 计数都没动
    assert.equal(result.status, 'ok')
    assert.equal(result.data.surface, 'ticket.triage')
    assert.equal(typeof result.data.commandId, 'string')
    const navigate = app.events.at(-1)
    assert.equal(navigate?.kind, 'navigate')
    assert.equal(navigate?.target.kind, 'task')
    assert.equal(navigate?.target.taskId, 'triage:T-1001')
    assert.equal(navigate?.target.objectId, 'T-1001')
    assert.equal(app.domain.calls.execute(), executeBefore)
    assert.equal(ticket.status, 'open')
    assert.equal(ticket.version, 1)
    // 4. 界面回报已应用
    const ack = await callJson(app.url, app.host.routes.navigateAck, {
      method: 'POST',
      body: { sessionId: selected.sessionId, commandId: result.data.commandId, status: 'applied' },
    })
    assert.equal(ack.body.ok, true)
    assert.equal(ack.body.status, 'applied')
  } finally {
    await app.stop()
  }
})

test('推草稿只进界面：proposal 事件，零业务写；采用与否只记账', async () => {
  // 1. 起服务并选中任务
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    const executeBefore = app.domain.calls.execute()
    // 2. 模型带草稿调界面工具（故意夹带一个声明外的字段）
    const result = await app.port.callTool(
      'hello_ui_ticket_triage',
      { draft: { action: 'accept', note: '发票抬头需重开', 发明字段: 'x' } },
      selected.sessionId,
    )
    // 3. 检查：草稿按登记清洗；只推 proposal；后端没动
    assert.equal(result.status, 'ok')
    assert.deepEqual(result.data.payload, { action: 'accept', note: '发票抬头需重开' })
    assert.equal(app.events.at(-1)?.kind, 'proposal')
    assert.equal(app.domain.calls.execute(), executeBefore)
    assert.equal(app.domain.backend.tickets[0].status, 'open')
    // 4. 人丢弃提案：只记账，不写业务
    const settled = await callJson(app.url, app.host.routes.proposalsSettle, {
      method: 'POST',
      body: { sessionId: selected.sessionId, proposalId: result.data.proposalId, outcome: 'dismissed' },
    })
    assert.equal(settled.body.ok, true)
    assert.equal(app.events.at(-1)?.kind, 'proposal-settled')
    assert.equal(app.domain.calls.execute(), executeBefore)
  } finally {
    await app.stop()
  }
})

test('跨字段规则由领域判：转派必须给工号（草稿期就拒绝）', async () => {
  // 1. 起服务并选中任务
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    // 2. 推一份「转派但没给工号」的草稿
    const result = await app.port.callTool(
      'hello_ui_ticket_triage',
      { draft: { action: 'reassign' } },
      selected.sessionId,
    )
    // 3. 检查：领域拒绝，理由说清缺什么；没有事件、没有业务写
    assert.equal(result.status, 'error')
    assert.equal(result.code, CODES.badDraft)
    assert.match(result.message, /转派必须给出受理人工号/)
    assert.equal(app.events.length, 0)
  } finally {
    await app.stop()
  }
})

test('落锤两段式：摘要 → 一次性句柄 → 真写入 → task-changed', async () => {
  // 1. 起服务并选中任务
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    const ticket = app.domain.backend.tickets[0]
    // 2. 第一次落锤：只要摘要与句柄
    const first = await callJson(app.url, app.host.routes.confirm, {
      method: 'POST',
      body: {
        sessionId: selected.sessionId,
        taskId: app.fixture.taskId,
        action: 'triage',
        input: { action: 'accept', note: '发票抬头需重开' },
      },
    })
    // 3. 检查：还没写；响应里没有后端凭据
    assert.equal(first.body.needConfirmation, true)
    assert.equal(first.body.confirmation.summary.动作, '提交分诊')
    assert.equal(first.body.confirmation.summary.工单, 'T-1001')
    assert.equal(JSON.stringify(first.body).includes('credential'), false, '后端凭据不能出 host')
    assert.equal(ticket.status, 'open')
    assert.equal(ticket.version, 1)
    // 4. 人按了提交：带句柄重试，领域凭据由 host 换回去
    const second = await callJson(app.url, app.host.routes.confirm, {
      method: 'POST',
      body: {
        sessionId: selected.sessionId,
        taskId: app.fixture.taskId,
        action: 'triage',
        input: { action: 'accept', note: '发票抬头需重开' },
        confirmationId: first.body.confirmation.confirmationId,
      },
    })
    // 5. 检查：这次真写了，并推了 task-changed 让 UI 刷新
    assert.equal(second.body.ok, true)
    assert.equal(second.body.data.status, 'triaged')
    assert.equal(ticket.status, 'triaged')
    assert.equal(ticket.version, 2)
    assert.equal(app.events.at(-1)?.kind, 'task-changed')
    assert.equal(app.events.at(-1)?.objectId, 'T-1001')
    assert.equal(app.host.pendingConfirmations(), 0, '句柄用完即作废')
    // 6. 同一个句柄再来一次 → 应被拒绝：任务已办结，后端裁决优先；总之不得再写一次
    //    （句柄本身的一次性由不变量 confirm-credential 单独验证）
    const replay = await callJson(app.url, app.host.routes.confirm, {
      method: 'POST',
      body: {
        sessionId: selected.sessionId,
        taskId: app.fixture.taskId,
        action: 'triage',
        input: { action: 'accept' },
        confirmationId: first.body.confirmation.confirmationId,
      },
    })
    assert.equal(replay.status, 409)
    assert.equal(replay.body.code, CODES.taskBlocked)
    assert.equal(ticket.version, 2, '重放不得再写一次')
  } finally {
    await app.stop()
  }
})

test('落锤之后：任务不再可办，按后端此刻的裁决拒绝', async () => {
  // 1. 起服务、选中任务并完成分诊
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    const first = await callJson(app.url, app.host.routes.confirm, {
      method: 'POST',
      body: { sessionId: selected.sessionId, taskId: app.fixture.taskId, action: 'triage', input: { action: 'accept' } },
    })
    await callJson(app.url, app.host.routes.confirm, {
      method: 'POST',
      body: {
        sessionId: selected.sessionId,
        taskId: app.fixture.taskId,
        action: 'triage',
        input: { action: 'accept' },
        confirmationId: first.body.confirmation.confirmationId,
      },
    })
    // 2. 再读一次任务详情
    const detail = await callJson(app.url, app.host.routes.taskDetail(app.fixture.taskId))
    // 3. 检查：服务端不再给动作，并说明卡在哪
    assert.deepEqual(detail.body.detail.actions, [])
    assert.match(detail.body.detail.blockedReason, /已分诊完成/)
    // 4. 尝试再落锤一次 → 应被拒绝
    const retry = await callJson(app.url, app.host.routes.confirm, {
      method: 'POST',
      body: { sessionId: selected.sessionId, taskId: app.fixture.taskId, action: 'triage', input: { action: 'accept' } },
    })
    assert.equal(retry.status, 409)
    assert.equal(retry.body.code, CODES.taskBlocked)
  } finally {
    await app.stop()
  }
})

test('服务端没给的动作不能落锤', async () => {
  // 1. 起服务并选中任务
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    // 2. 尝试一个后端此刻没给的动作
    const attempt = await callJson(app.url, app.host.routes.confirm, {
      method: 'POST',
      body: { sessionId: selected.sessionId, taskId: app.fixture.taskId, action: 'delete', input: {} },
    })
    // 3. 检查：拒绝，理由是「服务端此刻没有给这个动作」；业务没动
    assert.equal(attempt.status, 409)
    assert.equal(attempt.body.code, CODES.actionNotOffered)
    assert.equal(app.domain.backend.tickets[0].status, 'open')
  } finally {
    await app.stop()
  }
})

test('只读工具、未登记工具与无会话调用', async () => {
  // 1. 起服务并选中任务
  const app = await startHello()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    // 2. 调领域只读工具（存在与不存在各一次）
    const facts = await app.port.callTool('hello_ticket_facts', { ticketId: 'T-1002' }, selected.sessionId)
    const missing = await app.port.callTool('hello_ticket_facts', { ticketId: 'T-9999' }, selected.sessionId)
    // 3. 检查：读得到的事实如实给；读不到的按后端裁决拒绝
    assert.equal(facts.status, 'ok')
    assert.equal(facts.data.ticketId, 'T-1002')
    assert.equal(missing.status, 'error')
    assert.equal(missing.code, CODES.notFound)
    // 4. 尝试一个没登记的界面工具 → 应被拒绝
    const unknown = await app.host.executeTool('hello_ui_nope', {}, { sessionId: selected.sessionId })
    assert.equal(unknown.status, 'error')
    assert.equal(unknown.code, CODES.unknownSurface)
    // 5. 没有会话身份 → 工具如实说不可用
    const noSession = await app.host.executeTool('hello_ui_ticket_triage', {}, { sessionId: null })
    assert.equal(noSession.status, 'unavailable')
  } finally {
    await app.stop()
  }
})

test('对象面与页面面：不依赖任务绑定也能打开', async () => {
  // 1. 起服务（不选中任何任务）
  const app = await startHello()
  try {
    // 2. 用未绑定的会话打开看板与工单详情
    const board = await app.host.openSurface(app.unboundSessionId, { surface: 'ticket.board', params: { page: 2 } })
    const detail = await app.host.openSurface(app.unboundSessionId, {
      surface: 'ticket.detail',
      params: { ticketId: 'T-1002' },
    })
    // 3. 检查：导航目标按领域解析；参数原样带过去
    assert.equal(board.target.kind, 'page')
    assert.deepEqual(board.target.params, { page: 2 })
    assert.equal(detail.target.kind, 'object')
    assert.equal(detail.target.objectId, 'T-1002')
    // 4. 尝试一个格式不合法的工单号 → 应被拒绝（参数按登记清洗，缺必填即拒）
    await assert.rejects(
      () => app.host.openSurface(app.unboundSessionId, { surface: 'ticket.detail', params: { ticketId: 'X-1' } }),
      (error) =>  (error as any).code === CODES.badDraft,
    )
    // 5. 尝试一个不存在的工单号 → 领域如实说找不到
    await assert.rejects(
      () => app.host.openSurface(app.unboundSessionId, { surface: 'ticket.detail', params: { ticketId: 'T-9999' } }),
      (error) =>  (error as any).code === CODES.notFound,
    )
  } finally {
    await app.stop()
  }
})

test('绑定：新建会话挂到任务下；跨任务重绑被拒', async () => {
  // 1. 起服务，分别选中两条任务
  const app = await startHello()
  try {
    const first = await selectTask(app, app.fixture.taskId)
    const second = await selectTask(app, app.fixture.otherTaskId)
    // 2. 用户在任务一上新建了一条会话
    const extra = await app.port.session.create({ title: '用户新建的会话', workspace: WORKSPACE })
    const bound = await callJson(app.url, app.host.routes.bind, {
      method: 'POST',
      body: { taskId: app.fixture.taskId, sessionId: extra },
    })
    // 3. 检查：挂上了，默认会话不变；再绑一次幂等
    assert.equal(bound.body.added, true)
    assert.equal(bound.body.binding.defaultSessionId, first.sessionId)
    assert.equal(bound.body.binding.sessions.length, 2)
    const again = await callJson(app.url, app.host.routes.bind, {
      method: 'POST',
      body: { taskId: app.fixture.taskId, sessionId: extra },
    })
    assert.equal(again.body.added, false)
    // 4. 尝试把这条会话改绑到任务二 → 应被拒绝
    const cross = await callJson(app.url, app.host.routes.bind, {
      method: 'POST',
      body: { taskId: app.fixture.otherTaskId, sessionId: extra },
    })
    assert.equal(cross.status, 409)
    assert.equal(cross.body.code, 'session-bound-elsewhere')
    // 5. 绑定清单只回身份范围内的，且不带身份字段
    const listed = await callJson(app.url, app.host.routes.bindings)
    assert.equal(listed.body.items.length, 2)
    for (const item of listed.body.items) {
      assert.equal(item.accountId, undefined)
      assert.equal(item.namespace, undefined)
    }
    assert.notEqual(second.sessionId, first.sessionId)
  } finally {
    await app.stop()
  }
})

test('HTTP 边界：未知路径、方法、协议版本、请求体', async () => {
  // 1. 起服务
  const app = await startHello()
  try {
    // 2. 未知路径（含多一层的情况）
    const unknown = await callJson(app.url, '/agentic/nope')
    const deep = await callJson(app.url, `${app.host.routes.tasks}/a/b`)
    // 3. 方法不允许
    const wrongMethod = await callJson(app.url, app.host.routes.status, { method: 'POST' })
    // 4. 协议版本不符
    const mismatch = await callJson(app.url, app.host.routes.status, {
      headers: { 'x-agentic-protocol': String(PROTOCOL_VERSION + 1) },
    })
    // 5. 请求体过大、不是 JSON、不是对象
    const tooLarge = await callJson(app.url, app.host.routes.select, {
      method: 'POST',
      body: { taskId: 'x'.repeat(70_000) },
    })
    const badJson = await fetch(new URL(app.host.routes.select, app.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops',
    })
    const arrayBody = await fetch(new URL(app.host.routes.select, app.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '[1,2]',
    })
    // 6. 检查：每一种都按协议拒绝，并给出可判断的 code
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body.code, CODES.unknownRoute)
    assert.equal(deep.status, 404, '多一层路径不能被当成任务详情')
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.body.code, CODES.methodNotAllowed)
    assert.equal(mismatch.status, 409)
    assert.equal(mismatch.body.code, CODES.protocolMismatch)
    assert.equal(tooLarge.status, 413)
    assert.equal(badJson.status, 400)
    assert.equal(arrayBody.status, 400)
  } finally {
    await app.stop()
  }
})

test('栅栏：宿主拒绝时框架不碰业务', async () => {
  // 1. 起一个栅栏一律拒绝的宿主
  const app = await startHello({
    port: {
      fence: (_req, res) => {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, code: 'unauthorized', message: '测试栅栏拒绝', data: null }))
        return true
      },
    },
  })
  try {
    // 2. 走业务路径与握手
    const tasks = await callJson(app.url, app.host.routes.tasks)
    const status = await callJson(app.url, app.host.routes.status)
    // 3. 检查：都停在栅栏上；领域一次都没被调用
    assert.equal(tasks.status, 401)
    assert.equal(tasks.body.code, 'unauthorized')
    assert.equal(status.status, 401)
    assert.ok(app.port.inspect.fenceCalls.length >= 2)
    assert.equal(app.domain.calls.execute(), 0)
    assert.equal(app.host.bindingCount(), 0)
  } finally {
    await app.stop()
  }
})

test('SSE：订阅后收到 navigate 事件', async () => {
  // 1. 起服务并选中任务
  const app = await startHello()
  const controller = new AbortController()
  try {
    const selected = await selectTask(app, app.fixture.taskId)
    // 2. 订阅事件流，先读连接注释（确认服务端已登记订阅）
    const response = await fetch(new URL(`${app.host.routes.events}?sessionId=${encodeURIComponent(selected.sessionId)}&protocol=3`, app.url), { signal: controller.signal })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
    const stream =  (response.body as any)
    const reader =  (stream.getReader() as ReadableStreamDefaultReader<Uint8Array>)
    const state = { buffer: '' }
    const hello = await withTimeout(reader.read(), 5000, 'SSE 连接 5 秒内没有建立')
    state.buffer += new TextDecoder().decode(hello.value)
    assert.match(state.buffer, /: connected/)
    // 3. 打开一面，推事件
    const opened = await app.host.openSurface(selected.sessionId, { surface: 'ticket.board' })
    // 4. 检查：订阅者收到同一条 navigate，commandId 对得上
    const event = await withTimeout(readSseEvent(reader, state), 5000, 'SSE 5 秒内没收到 navigate 事件')
    assert.equal(event.kind, 'navigate')
    assert.equal(event.commandId, opened.commandId)
    assert.equal(event.surface, 'ticket.board')
  } finally {
    controller.abort()
    await app.stop()
  }
})

test('未配置工作区：如实拒绝，不偷偷建会话', async () => {
  // 1. 起一个没有工作区的服务
  const app = await startHello({ workspace: '' })
  try {
    // 2. 尝试选中任务
    const selected = await callJson(app.url, app.host.routes.select, {
      method: 'POST',
      body: { taskId: app.fixture.taskId },
    })
    // 3. 检查：握手如实报未配置；选中被拒
    const status = await callJson(app.url, app.host.routes.status)
    assert.equal(status.body.workspace.configured, false)
    assert.equal(status.body.workspace.path, null)
    assert.equal(selected.status, 503)
    assert.equal(selected.body.code, CODES.workspaceNotConfigured)
    assert.equal(app.port.inspect.sessions.size, 1, '只有脚手架建的那条会话')
  } finally {
    await app.stop()
  }
})

test('存储不可用：握手如实报未就绪，业务路径不假装能用', async () => {
  // 1. 起一个存储打不开的服务
  const app = await startHello({ port: { storeUnavailable: true } })
  try {
    // 2. 握手与业务路径各走一次
    const status = await callJson(app.url, app.host.routes.status)
    const tasks = await callJson(app.url, app.host.routes.tasks)
    // 3. 检查：握手仍可用（UI 能据此报错），业务路径如实失败
    assert.equal(status.status, 200)
    assert.equal(status.body.ready, false)
    assert.equal(status.body.error.code, CODES.storageUnavailable)
    assert.equal(tasks.status, 503)
    assert.equal(tasks.body.code, CODES.storageUnavailable)
  } finally {
    await app.stop()
  }
})

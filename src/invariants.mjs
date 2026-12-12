// @ts-check
/**
 * 可执行不变量：把契约从文档变成能跑的检查。
 *
 * 每条不变量都是「一条能被证伪的断言」，检查时真去走一遍协议与工具面：
 * 握手、选中任务、打开、推草稿、落锤两段式、导航回执。
 * 任何一条不成立都抛错并带上「期望什么、实际什么」，不靠人读日志。
 *
 * 这份清单是契约的**可执行副本**：文档里写了不算，代码里能跑才算。
 * 领域接入新框架时跑一遍 `verifyInvariants`，就等于按契约自检一遍。
 */
import { AgenticError, CODES, EVENTS, IMPLEMENTED_EVENT_KINDS, PROTOCOL_VERSION, isReservedKind } from './protocol.mjs'
import { parametersOf, surfaceOf, toolNameOf } from './registry.mjs'

/** @typedef {import('./registry.mjs').Surface} Surface */
/** @typedef {import('./host.mjs').AgenticHost} AgenticHost */

/**
 * @typedef {object} InvariantFixture
 * @property {string} baseUrl 测试宿主起的地址
 * @property {string} accountId 领域身份（验证按身份范围反查）
 * @property {string} taskId 要绑定的任务
 * @property {string} [otherTaskId] 另一条任务（验证跨任务落锤被拒）
 * @property {string} unboundSessionId 一条没有绑定任务的会话
 * @property {{ surfaceId: string, draft: Record<string, unknown> }} proposal 一份合法的提案样例
 * @property {{ action: string, otherAction: string, input?: Record<string, unknown> }} confirm 一份合法的落锤样例；otherAction 是服务端此刻同样给了的另一个动作
 * @property {{ execute: () => number, validateDraft: () => number }} calls 领域调用计数
 * @property {() => Record<string, unknown>[]} events 推给 UI 的事件回放
 * @property {() => string[]} registeredTools 宿主上实际注册的工具名
 * @property {() => string[]|null} restrictedTools 宿主放行的工具名
 */

/**
 * @typedef {object} SharedState
 * @property {string} [boundSessionId]
 * @property {Record<string, any>} [binding]
 * @property {string} [navigationCommandId]
 */

/**
 * @typedef {{ id: string, title: string, statement: string, verify: (host: AgenticHost, fixture: InvariantFixture, state: SharedState) => Promise<string> }} Invariant
 */

export const INVARIANTS = Object.freeze(
  /** @type {Invariant[]} */ ([
    {
      id: 'protocol-handshake',
      title: '握手与版本',
      statement: 'GET /status 回协议版本与就绪状态；版本头不符即拒绝；保留能力不出现在已实现事件里。',
      verify: verifyProtocolHandshake,
    },
    {
      id: 'tool-surface-parity',
      title: '登记是唯一来源',
      statement: '每个登记的面恰好派生一个模型工具；工具入参 schema 与登记逐字一致；UI 读到的登记与 host 手里的一致。',
      verify: verifyToolSurfaceParity,
    },
    {
      id: 'no-write-tool',
      title: '模型工具面没有写入口',
      statement: '宿主注册与放行的工具恰好是「领域只读工具 + 登记派生工具」；工具入参里没有确认句柄或凭据字段；落锤只走 HTTP。',
      verify: verifyNoWriteTool,
    },
    {
      id: 'open-is-navigation',
      title: '打开只导航',
      statement: '打开一面不调用领域 execute，只推一条 navigate 事件，并带回可回执的 commandId。',
      verify: verifyOpenIsNavigation,
    },
    {
      id: 'draft-is-local',
      title: '草稿只进界面',
      statement: '推草稿不调用领域 execute，只推一条 proposal 事件；落锤永远由人按。',
      verify: verifyDraftIsLocal,
    },
    {
      id: 'unknown-surface-rejected',
      title: '没登记就没有入口',
      statement: '打开与推草稿都拒绝未登记的面（400 unknown-surface），助手不能凭空发明界面。',
      verify: verifyUnknownSurfaceRejected,
    },
    {
      id: 'draft-shape-enforced',
      title: '草稿形状由登记说了算',
      statement: '声明外的键被丢弃；草稿必填缺失被拒；不收草稿的面拒绝草稿；清洗后为空被拒。',
      verify: verifyDraftShapeEnforced,
    },
    {
      id: 'confirm-credential',
      title: '确认两段式与凭据不外泄',
      statement: '首次落锤只回摘要与一次性句柄，响应里没有后端凭据；句柄用一次即作废；句柄与动作对不上即拒绝。',
      verify: verifyConfirmCredential,
    },
    {
      id: 'target-must-be-bound',
      title: '落锤必须落在绑定任务上',
      statement: '未绑定会话不能落锤也不能开任务面；会话不能替别的任务落锤。',
      verify: verifyTargetMustBeBound,
    },
    {
      id: 'scope-fail-closed',
      title: '按会话反查必须带身份范围',
      statement: '缺身份范围、换命名空间、换账号都查不到绑定；回给浏览器的绑定不带身份字段。',
      verify: verifyScopeFailClosed,
    },
    {
      id: 'navigate-idempotent',
      title: '导航指令可回执且不重复',
      statement: '同一 commandId 重复回执不改变结局也不再推事件；未知 commandId 与非法状态被拒；每次打开是一条新指令。',
      verify: verifyNavigateIdempotent,
    },
  ]),
)

/**
 * 跑一遍全部不变量。先按协议选中任务（后续检查都建立在一条已绑定的会话上）。
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @returns {Promise<{ ok: boolean, results: { id: string, title: string, ok: boolean, detail: string }[] }>}
 */
export async function verifyInvariants(host, fixture) {
  /** @type {{ id: string, title: string, ok: boolean, detail: string }[]} */
  const results = []
  /** @type {SharedState} */
  const state = {}

  try {
    const response = await callJson(fixture.baseUrl, host.routes.select, {
      method: 'POST',
      body: { taskId: fixture.taskId },
    })
    if (response.status !== 200 || response.body?.ok !== true) {
      throw new Error(`选中任务失败：${response.status} ${JSON.stringify(response.body)}`)
    }
    state.boundSessionId = response.body.sessionId
    state.binding = response.body.binding
  } catch (error) {
    return {
      ok: false,
      results: [{ id: 'prepare', title: '准备：按协议选中任务', ok: false, detail: messageOf(error) }],
    }
  }

  for (const invariant of INVARIANTS) {
    try {
      const detail = await invariant.verify(host, fixture, state)
      results.push({ id: invariant.id, title: invariant.title, ok: true, detail })
    } catch (error) {
      // 失败详情必须带得上错误码：只看中文说明定位不到是哪条边界
      const detail =
        error instanceof AgenticError
          ? `${error.code}（${error.status}）：${error.message}`
          : messageOf(error)
      results.push({ id: invariant.id, title: invariant.title, ok: false, detail })
    }
  }
  return { ok: results.every((result) => result.ok), results }
}

// ───────────────────────── 各条不变量 ─────────────────────────

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 */
async function verifyProtocolHandshake(host, fixture) {
  const good = await callJson(fixture.baseUrl, host.routes.status, {
    headers: { 'x-agentic-protocol': String(PROTOCOL_VERSION) },
  })
  assert(good.status === 200, `握手应返回 200，实际 ${good.status}`)
  assert(good.body?.protocolVersion === PROTOCOL_VERSION, `握手应回协议版本 ${PROTOCOL_VERSION}，实际 ${String(good.body?.protocolVersion)}`)
  assert(good.body?.ready === true, `握手应报就绪，实际 ${JSON.stringify(good.body?.error ?? null)}`)
  assert(
    good.body?.identity?.accountId === fixture.accountId,
    `握手应回领域身份 ${fixture.accountId}，实际 ${String(good.body?.identity?.accountId)}`,
  )

  const bad = await callJson(fixture.baseUrl, host.routes.status, {
    headers: { 'x-agentic-protocol': String(PROTOCOL_VERSION + 1) },
  })
  assert(bad.status === 409, `版本不符应返回 409，实际 ${bad.status}`)
  assert(bad.body?.code === CODES.protocolMismatch, `版本不符应回 ${CODES.protocolMismatch}，实际 ${String(bad.body?.code)}`)

  for (const kind of IMPLEMENTED_EVENT_KINDS) {
    assert(!isReservedKind(kind), `保留能力 ${kind} 不该出现在已实现事件里`)
  }
  return `握手报 ${PROTOCOL_VERSION}；版本不符 409 ${CODES.protocolMismatch}；保留能力未实现`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 */
async function verifyToolSurfaceParity(host, fixture) {
  const specs = host.toolSpecs()
  const uiSpecs = specs.filter((spec) => spec.kind === 'surface')
  assert(
    uiSpecs.length === host.surfaces.length,
    `登记 ${host.surfaces.length} 个面，派生工具 ${uiSpecs.length} 个：必须一一对应`,
  )
  for (const surface of host.surfaces) {
    const name = toolNameOf(surface, host.toolPrefix)
    const matches = uiSpecs.filter((spec) => spec.name === name)
    assert(matches.length === 1, `面 ${surface.id} 应恰好派生工具 ${name}，实际 ${matches.length} 个`)
    const expected = JSON.stringify(parametersOf(surface))
    const actual = JSON.stringify(matches[0].parameters)
    assert(actual === expected, `工具 ${name} 的入参 schema 与登记不一致：登记 ${expected}，工具 ${actual}`)
    const properties = /** @type {any} */ (matches[0].parameters).properties
    assert(
      surface.draft === null || properties?.draft !== undefined,
      `面 ${surface.id} 收草稿，工具 ${name} 的入参却没派生 draft`,
    )
  }

  const listed = await callJson(fixture.baseUrl, host.routes.surfaces)
  assert(listed.status === 200, `读取登记应返回 200，实际 ${listed.status}`)
  const ids = /** @type {any[]} */ (listed.body?.surfaces ?? []).map((item) => item.id).sort()
  const expectedIds = host.surfaces.map((surface) => surface.id).sort()
  assert(
    JSON.stringify(ids) === JSON.stringify(expectedIds),
    `UI 读到的登记 ${JSON.stringify(ids)} 与 host 手里 ${JSON.stringify(expectedIds)} 不一致`,
  )
  return `${host.surfaces.length} 个面各派生一个工具，入参 schema 与登记逐字一致`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 */
async function verifyNoWriteTool(host, fixture) {
  const specs = host.toolSpecs()
  for (const spec of specs) {
    assert(spec.kind === 'read' || spec.kind === 'surface', `工具 ${spec.name} 的类别 ${String(spec.kind)} 不在允许的两类里`)
    const properties = Object.keys(/** @type {any} */ (spec.parameters)?.properties ?? {})
    for (const forbidden of ['confirmationId', 'credential', 'idempotencyKey']) {
      assert(!properties.includes(forbidden), `工具 ${spec.name} 的入参里出现了 ${forbidden}：模型不得自带确认句柄或凭据`)
    }
  }

  const names = specs.map((spec) => spec.name).sort()
  const registered = [...fixture.registeredTools()].sort()
  assert(
    JSON.stringify(registered) === JSON.stringify(names),
    `宿主注册的工具 ${JSON.stringify(registered)} 与契约工具面 ${JSON.stringify(names)} 不一致`,
  )
  const restricted = fixture.restrictedTools()
  assert(restricted !== null, '宿主没有限制工具面：模型能看见契约之外的东西')
  assert(
    JSON.stringify([...restricted].sort()) === JSON.stringify(names),
    `宿主放行的工具 ${JSON.stringify([...restricted].sort())} 与契约工具面 ${JSON.stringify(names)} 不一致`,
  )

  for (const spec of specs.filter((item) => item.kind === 'surface')) {
    assert(spec.description.includes('打开只做导航'), `工具 ${spec.name} 的描述没写「打开只做导航」`)
    assert(spec.description.includes('落锤由用户自己按'), `工具 ${spec.name} 的描述没写「落锤由用户自己按」`)
  }
  assert(typeof host.routes.confirm === 'string', '落锤入口应是 HTTP 路由，不该出现在模型工具面')
  return `工具面 ${names.length} 个，全部是只读或登记派生；放行名单一致；落锤只在 ${host.routes.confirm}`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @param {SharedState} state
 */
async function verifyOpenIsNavigation(host, fixture, state) {
  const sessionId = requireBound(state)
  const surface = taskSurface(host)
  const executeBefore = fixture.calls.execute()
  const eventsBefore = fixture.events().length

  const result = await host.openSurface(sessionId, { surface: surface.id })

  assert(
    fixture.calls.execute() === executeBefore,
    `打开「${surface.id}」调用了领域 execute：打开必须零业务写`,
  )
  const fresh = fixture.events().slice(eventsBefore)
  assert(fresh.length === 1, `打开应只推一条事件，实际 ${fresh.length} 条：${JSON.stringify(fresh.map((event) => event.kind))}`)
  assert(fresh[0].kind === EVENTS.navigate, `打开推的事件应是 ${EVENTS.navigate}，实际 ${String(fresh[0].kind)}`)
  assert(typeof result.commandId === 'string' && result.commandId !== '', '打开必须带回可回执的 commandId')
  state.navigationCommandId = result.commandId
  return `打开「${surface.id}」零业务写，只推一条 ${EVENTS.navigate}，commandId=${result.commandId}`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @param {SharedState} state
 */
async function verifyDraftIsLocal(host, fixture, state) {
  const sessionId = requireBound(state)
  const surface = surfaceOf(host.surfaces, fixture.proposal.surfaceId)
  const executeBefore = fixture.calls.execute()
  const eventsBefore = fixture.events().length

  const result = await host.proposeSurface(sessionId, { surface: surface.id, draft: fixture.proposal.draft })

  assert(
    fixture.calls.execute() === executeBefore,
    `推草稿到「${surface.id}」调用了领域 execute：草稿必须零业务写`,
  )
  const fresh = fixture.events().slice(eventsBefore)
  assert(fresh.length === 1, `推草稿应只推一条事件，实际 ${fresh.length} 条`)
  assert(fresh[0].kind === EVENTS.proposal, `推草稿推的事件应是 ${EVENTS.proposal}，实际 ${String(fresh[0].kind)}`)
  assert(typeof result.proposalId === 'string' && result.proposalId !== '', '提案必须带回 proposalId，供界面采用或忽略')
  return `推草稿到「${surface.id}」零业务写，只推一条 ${EVENTS.proposal}`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} _fixture
 * @param {SharedState} state
 */
async function verifyUnknownSurfaceRejected(host, _fixture, state) {
  const sessionId = requireBound(state)
  const invented = 'no.such.surface'
  await expectError(() => host.openSurface(sessionId, { surface: invented }), 400, CODES.unknownSurface)
  await expectError(
    () => host.proposeSurface(sessionId, { surface: invented, draft: { anything: 1 } }),
    400,
    CODES.unknownSurface,
  )
  return `未登记的面 ${invented} 在打开与推草稿两条路上都被拒绝`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @param {SharedState} state
 */
async function verifyDraftShapeEnforced(host, fixture, state) {
  const sessionId = requireBound(state)
  const surface = surfaceOf(host.surfaces, fixture.proposal.surfaceId)
  if (surface.draft === null) throw new Error(`样例面 ${surface.id} 不收草稿：fixture.proposal 应指向一个收草稿的面`)

  const declared = new Set(surface.draft.fields.map((field) => field.name))
  const result = await host.proposeSurface(sessionId, {
    surface: surface.id,
    draft: { ...fixture.proposal.draft, __invented: 'x', 恶意字段: 1 },
  })
  for (const key of Object.keys(result.payload)) {
    assert(declared.has(key), `声明外的字段 ${key} 漏进了草稿：领域与模型都不能替类型发明字段`)
  }

  const required = surface.draft.required ?? []
  if (required.length > 0) {
    const missing = required[0]
    const partial = { ...fixture.proposal.draft }
    delete partial[missing]
    await expectError(
      () => host.proposeSurface(sessionId, { surface: surface.id, draft: partial }),
      400,
      CODES.badDraft,
    )
  }

  const noDraft = host.surfaces.find((item) => item.draft === null)
  if (noDraft !== undefined) {
    await expectError(
      () => host.proposeSurface(sessionId, { surface: noDraft.id, draft: { anything: 1 } }),
      400,
      CODES.noDraft,
    )
  }

  const emptyCode = required.length > 0 ? CODES.badDraft : CODES.emptyProposal
  await expectError(() => host.proposeSurface(sessionId, { surface: surface.id, draft: {} }), 400, emptyCode)
  return `声明外字段被丢弃；必填缺失与空草稿被拒；不收草稿的面拒绝草稿`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @param {SharedState} state
 */
async function verifyConfirmCredential(host, fixture, state) {
  const sessionId = requireBound(state)
  const { action, otherAction, input } = fixture.confirm
  const eventsBefore = fixture.events().length
  const executeBefore = fixture.calls.execute()

  // 1. 首次落锤：只要摘要与一次性句柄
  const first = await callJson(fixture.baseUrl, host.routes.confirm, {
    method: 'POST',
    body: { sessionId, taskId: fixture.taskId, action, input: input ?? {} },
  })
  assert(first.status === 200, `首次落锤应返回 200，实际 ${first.status}：${JSON.stringify(first.body)}`)
  assert(first.body?.needConfirmation === true, '首次落锤必须先要确认，不能直接写')
  const serialized = JSON.stringify(first.body)
  assert(!serialized.includes('credential'), `确认响应里出现了凭据字段：${serialized}`)
  const handle = first.body?.confirmation?.confirmationId
  assert(typeof handle === 'string' && handle !== '', '确认响应必须给出一次性句柄')
  assert(fixture.events().length === eventsBefore, '还没落锤就推了事件：确认前不得声称事实已变')

  // 2. 句柄用在别的动作上 → 拒绝；取出即作废
  const mismatched = await callJson(fixture.baseUrl, host.routes.confirm, {
    method: 'POST',
    body: { sessionId, taskId: fixture.taskId, action: otherAction, input: input ?? {}, confirmationId: handle },
  })
  assert(
    mismatched.body?.code === CODES.confirmationInvalid,
    `句柄用在别的动作上应被拒绝（${CODES.confirmationInvalid}），实际 ${mismatched.status} ${JSON.stringify(mismatched.body)}`,
  )

  // 3. 对不上的句柄不能留着再试：同一个句柄再来一次 → 仍然拒绝
  const replay = await callJson(fixture.baseUrl, host.routes.confirm, {
    method: 'POST',
    body: { sessionId, taskId: fixture.taskId, action, input: input ?? {}, confirmationId: handle },
  })
  assert(
    replay.body?.code === CODES.confirmationInvalid,
    `句柄重放应被拒绝（${CODES.confirmationInvalid}），实际 ${replay.status} ${JSON.stringify(replay.body)}`,
  )

  // 4. 整个过程没有业务写、没有事件：确认前事实不变
  assert(fixture.events().length === eventsBefore, '确认前不得推事件')
  assert(fixture.calls.execute() === executeBefore + 1, '只有首次那一次问过领域，之后不该再落锤')
  return `首次只要摘要与句柄、响应无凭据；句柄与动作对不上被拒且即作废`
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @param {SharedState} state
 */
async function verifyTargetMustBeBound(host, fixture, state) {
  const sessionId = requireBound(state)
  const surface = taskSurface(host)
  const { action, input } = fixture.confirm

  await expectError(
    () => host.confirm({ sessionId: fixture.unboundSessionId, taskId: fixture.taskId, action, input: input ?? {} }),
    409,
    CODES.sessionNotBound,
  )
  await expectError(
    () => host.openSurface(fixture.unboundSessionId, { surface: surface.id }),
    409,
    CODES.sessionNotBound,
  )

  let detail = '未绑定会话不能落锤也不能开任务面'
  const otherTaskId = fixture.otherTaskId
  if (otherTaskId !== undefined) {
    await expectError(
      () => host.confirm({ sessionId, taskId: otherTaskId, action, input: input ?? {} }),
      409,
      CODES.taskNotBound,
    )
    detail += `；会话不能替任务 ${otherTaskId} 落锤`
  }
  return detail
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @param {SharedState} state
 */
async function verifyScopeFailClosed(host, fixture, state) {
  const sessionId = requireBound(state)
  assert(
    host.lookupSession(sessionId, null) === undefined,
    '缺身份范围仍按会话查到了绑定：反查必须 fail closed',
  )
  assert(
    host.lookupSession(sessionId, { accountId: fixture.accountId, namespace: 'other-namespace' }) === undefined,
    '换了命名空间仍查到了绑定',
  )
  assert(
    host.lookupSession(sessionId, { accountId: 'someone-else', namespace: host.namespace }) === undefined,
    '换了账号仍查到了绑定',
  )
  assert(
    host.lookupSession(sessionId, { accountId: fixture.accountId, namespace: host.namespace }) !== undefined,
    '身份范围正确却查不到绑定',
  )

  const listed = await callJson(fixture.baseUrl, host.routes.bindings)
  assert(listed.status === 200, `读取绑定应返回 200，实际 ${listed.status}`)
  for (const item of listed.body?.items ?? []) {
    assert(item.accountId === undefined && item.namespace === undefined, '回给浏览器的绑定带上了身份字段')
    assert(typeof item.taskId === 'string' && item.taskId !== '', '绑定必须带 taskId')
  }
  return '缺范围、换命名空间、换账号都查不到；回给浏览器的绑定不带身份字段'
}

/**
 * @param {AgenticHost} host
 * @param {InvariantFixture} fixture
 * @param {SharedState} state
 */
async function verifyNavigateIdempotent(host, fixture, state) {
  const sessionId = requireBound(state)
  const commandId = state.navigationCommandId
  if (commandId === undefined) throw new Error('依赖 open-is-navigation 先通过：没有可回执的 commandId')

  const first = await callJson(fixture.baseUrl, host.routes.navigateAck, {
    method: 'POST',
    body: { commandId, status: 'applied' },
  })
  assert(first.status === 200 && first.body?.status === 'applied', `首次回执应成功，实际 ${first.status} ${JSON.stringify(first.body)}`)

  const eventsBefore = fixture.events().length
  const second = await callJson(fixture.baseUrl, host.routes.navigateAck, {
    method: 'POST',
    body: { commandId, status: 'applied' },
  })
  assert(second.body?.status === 'applied', `重复回执改变了结局：${JSON.stringify(second.body)}`)
  assert(fixture.events().length === eventsBefore, '重复回执又推了一次事件：同一条指令只能应用一次')

  await expectError(() => host.ackNavigation({ commandId: 'nav-not-real', status: 'applied' }), 400, CODES.badCommandId)
  await expectError(() => host.ackNavigation({ commandId, status: 'teleported' }), 400, CODES.badRequest)

  const surface = taskSurface(host)
  const reopened = await host.openSurface(sessionId, { surface: surface.id })
  assert(reopened.commandId !== commandId, '重新打开必须是一条新指令，不能复用旧 commandId')
  return '同一 commandId 重复回执不改变结局；未知 commandId 与非法状态被拒；重新打开是新指令'
}

// ───────────────────────── 小工具 ─────────────────────────

/**
 * @param {AgenticHost} host
 * @returns {Surface}
 */
function taskSurface(host) {
  const surface = host.surfaces.find((item) => item.scope === 'task')
  if (surface === undefined) throw new Error('登记里没有一个 task 作用域的面：无法验证任务绑定相关的不变量')
  return surface
}

/**
 * @param {SharedState} state
 * @returns {string}
 */
function requireBound(state) {
  if (state.boundSessionId === undefined) throw new Error('没有已绑定的会话：准备步骤没成功')
  return state.boundSessionId
}

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

/**
 * 断言某个动作被框架以指定状态与错误码拒绝。
 * @param {() => unknown} action 同步或异步都行
 * @param {number} status
 * @param {string} code
 */
async function expectError(action, status, code) {
  try {
    await action()
  } catch (error) {
    if (error instanceof AgenticError) {
      assert(
        error.status === status && error.code === code,
        `期望被拒 ${status} ${code}，实际 ${error.status} ${error.code}：${error.message}`,
      )
      return
    }
    throw new Error(`期望 AgenticError(${status}, ${code})，实际抛出 ${messageOf(error)}`)
  }
  throw new Error(`期望被拒 ${status} ${code}，实际通过了`)
}

/**
 * @param {string} baseUrl
 * @param {string} path
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [options]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function callJson(baseUrl, path, options = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  /** @type {any} */
  let body = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      body = { raw: text }
    }
  }
  return { status: response.status, body }
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

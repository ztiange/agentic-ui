/**
 * 面插件契约：组合器只做三件事 —— 认领、合并、分派。
 *
 * 这组测试盯的是「加一个页面要不要改框架」：
 * - 两个插件各自的面能合成一份登记，工具与提示段照旧从登记派生；
 * - 导航回到面所属的那个插件，而不是先到某个中央 `if` 分支；
 * - 冲突（面重复、插件重名、只读工具重名）在装配期失败，不等到某次导航；
 * - 落锤不按面分派：它属于域，组合时必须给。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, composeSurfacePlugins, createAgenticHost, defineSurfacePlugin } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { WORKSPACE, callJson } from './support/hello.ts'

export type SurfacePlugin = import('../src/plugin.ts').SurfacePlugin


const TASK = {
  id: 'demo:1',
  type: 'demo',
  title: 'Demo',
  status: 'open',
  since: '2026-12-12T00:00:00.000Z',
  target: { type: 'demo', id: 'x' },
}
const DETAIL = {
  task: TASK,
  target: TASK.target,
  actions: [],
  blockedReason: '这组测试没有落锤动作',
  facts: {},
  asOf: '2026-12-12T00:00:00.000Z',
}

/**
 * 一个最小的面：只导航，不收草稿。
 */
function surfaceOf(id: string): import('../src/registry.ts').Surface {
  return {
    id,
    title: id,
    intent: `打开 ${id}`,
    kind: 'view',
    scope: 'page',
    params: [],
    draft: null,
    lands: '只读一面：没有任何落锤动作',
  }
}

/**
 * 一个最小插件：`resolveTarget` 只回答「我是谁的面」。
 */
function pluginOf(id: string, surfaceIds: string[], extra: Partial<SurfacePlugin> = {}): SurfacePlugin {
  return {
    id,
    surfaces: surfaceIds.map(surfaceOf),
    resolveTarget: async ({ surface }) => ({ kind: 'page', view: surface.id, params: { from: id } }),
    ...extra,
  }
}

/**
 * 域级设置：所有用例共用，只有插件列表不同。
 */
function baseOptions(plugins: SurfacePlugin[]) {
  return {
    namespace: 'demo',
    identity: async () => ({ accountId: 'E1', displayName: '演示' }),
    tasks: { list: async () => [TASK], detail: async () => DETAIL },
    fingerprintOf: ( task: any) => `${task.type}|${task.id}`,
    execute: async () => {
      throw new Error('这组测试不该走到落锤')
    },
    plugins,
  }
}

// ───────────────────────── 组合：认领、合并、分派 ─────────────────────────

test('组合：两个插件的面合成一份登记，导航回到面所属的插件', async () => {
  // 1. 两个插件各带一个面
  const composed = composeSurfacePlugins(baseOptions([pluginOf('alpha', ['alpha.view']), pluginOf('beta', ['beta.view'])]))
  // 2. 检查：登记是两份面的并集，归属表按面记录插件
  assert.deepEqual(
    composed.registry.map((surface) => surface.id),
    ['alpha.view', 'beta.view'],
  )
  assert.equal(composed.owners.get('alpha.view')?.id, 'alpha')
  assert.equal(composed.owners.get('beta.view')?.id, 'beta')
  // 3. 同一个适配器按面分派，各自拿到自己的插件给的参数
  const alpha = await composed.adapter.resolveTarget({
    sessionId: 's1',
    surface: composed.registry[0],
    params: {},
    binding: null,
    detail: null,
  })
  const beta = await composed.adapter.resolveTarget({
    sessionId: 's1',
    surface: composed.registry[1],
    params: {},
    binding: null,
    detail: null,
  })
  assert.deepEqual(alpha, { kind: 'page', view: 'alpha.view', params: { from: 'alpha' } })
  assert.deepEqual(beta, { kind: 'page', view: 'beta.view', params: { from: 'beta' } })
  // 4. 域级字段原样保留：身份、任务、指纹、落锤都只有一份
  assert.equal(composed.adapter.namespace, 'demo')
  assert.equal(typeof composed.adapter.execute, 'function')
})

test('只读工具：多个插件的工具合并，名字冲突在装配期失败', () => {
  // 1. 两个插件各带一个只读工具
  const composed = composeSurfacePlugins(
    baseOptions([
      pluginOf('alpha', ['alpha.view'], {
        readTools: [{ name: 'demo_read_alpha', description: '读 alpha', parameters: {}, execute: async () => ({}) }],
      }),
      pluginOf('beta', ['beta.view'], {
        readTools: [{ name: 'demo_read_beta', description: '读 beta', parameters: {}, execute: async () => ({}) }],
      }),
    ]),
  )
  // 2. 检查：两个工具都在
  assert.deepEqual(
    composed.adapter.readTools?.map((tool) => tool.name),
    ['demo_read_alpha', 'demo_read_beta'],
  )
  // 3. 两个插件用同一个工具名 → 应被拒绝：合并后模型分不清是哪个插件的
  assert.throws(
    () =>
      composeSurfacePlugins(
        baseOptions([
          pluginOf('alpha', ['alpha.view'], {
            readTools: [{ name: 'demo_read_same', description: 'a', parameters: {}, execute: async () => ({}) }],
          }),
          pluginOf('beta', ['beta.view'], {
            readTools: [{ name: 'demo_read_same', description: 'b', parameters: {}, execute: async () => ({}) }],
          }),
        ]),
      ),
    /只读工具重名：demo_read_same/,
  )
})

test('冲突：面被两个插件同时认领，报出双方插件名', () => {
  assert.throws(
    () => composeSurfacePlugins(baseOptions([pluginOf('alpha', ['same.view']), pluginOf('beta', ['same.view'])])),
    /面 same\.view 被两个插件同时认领：alpha 与 beta/,
  )
})

test('冲突：插件 id 重复与插件形状不合法，都在装配期失败', () => {
  // 1. 两个插件同名
  assert.throws(
    () => composeSurfacePlugins(baseOptions([pluginOf('alpha', ['a.view']), pluginOf('alpha', ['b.view'])])),
    /面插件 id 重复：alpha/,
  )
  // 2. 缺 resolveTarget
  assert.throws(
    () => defineSurfacePlugin( (({ id: 'alpha', surfaces: [surfaceOf('a.view')] }) as any)),
    /面插件 alpha 缺少 resolveTarget/,
  )
  // 3. 坏 id
  assert.throws(() => defineSurfacePlugin( (({ id: 'Alpha View', surfaces: [], resolveTarget: async () => ({}) }) as any)), /id 不合法/)
  // 4. 一个插件都没有
  assert.throws(() => composeSurfacePlugins(baseOptions([])), /至少要有一个面插件/)
})

test('落锤必须由域给：插件不提供 execute，组合缺了它直接失败', () => {
  // 1. 去掉域级的 execute
  const options = baseOptions([pluginOf('alpha', ['alpha.view'])])
  // @ts-expect-error 故意缺 execute
  delete options.execute
  // 2. 检查：组合期就失败，而不是等到第一次落锤
  assert.throws(() => composeSurfacePlugins(options), /插件组合\.execute 必须是函数/)
})

test('面自身的形状仍由登记层校验：插件不能绕过登记规则', () => {
  // 1. 一个 title 为空的面
  const empty = { ...surfaceOf('alpha.view'), title: '' }
  // 2. 检查：报错来自登记层，措辞指向具体面
  assert.throws(
    () =>
      composeSurfacePlugins(
        baseOptions([{ id: 'alpha', surfaces: [ (empty as any)], resolveTarget: async () => ({ kind: 'page' }) }]),
      ),
    /界面 alpha\.view 的 title 必须是非空字符串/,
  )
})

// ───────────────────────── 装进 host：工具与提示从合并后的登记派生 ─────────────────────────

test('装配：只读工具不能遮蔽最终前缀派生的界面工具', () => {
  const plugins = baseOptions([
    pluginOf('alpha', ['alpha.view']),
    pluginOf('beta', ['beta.view'], {
      readTools: [{ name: 'custom_ui_alpha_view', description: '查询', parameters: {}, execute: async () => ({}) }],
    }),
  ])
  const port = createTestHostPort()
  assert.throws(
    () => createAgenticHost({ plugins, toolPrefix: 'custom', host: port, workspace: WORKSPACE }),
    { code: CODES.badPlugin, message: /custom_ui_alpha_view/ },
  )
  assert.equal(port.inspect.stores.size, 0)
  assert.equal(port.inspect.tools.size, 0)
})

test('装配：直接传入的适配器也不能用只读工具覆盖默认前缀派生的界面工具', () => {
  const { registry, adapter } = composeSurfacePlugins(baseOptions([pluginOf('alpha', ['alpha.view'])]))
  adapter.readTools = [{ name: 'demo_ui_alpha_view', description: '查询', parameters: {}, execute: async () => ({}) }]
  assert.throws(
    () => createAgenticHost({ registry, adapter, host: createTestHostPort(), workspace: WORKSPACE }),
    { code: 'bad-adapter', message: /demo_ui_alpha_view/ },
  )
})

test('打开和提案使用相同的界面参数规则，缺参或格式错误时不发事件', async (t) => {
  const surface = surfaceOf('alpha.edit')
  surface.params = [{ name: 'itemId', type: 'string', description: '对象号', required: true, pattern: '^A[0-9]+$' }]
  surface.draft = { fields: [{ name: 'note', type: 'string', description: '备注' }] }
  const { adapter, registry } = composeSurfacePlugins(baseOptions([pluginOf('alpha', [], { surfaces: [surface] })]))
  const validated: Record<string, unknown>[] = []
  adapter.validateDraft = async ({ params, draft }) => {
    validated.push(params)
    return draft
  }
  const port = createTestHostPort()
  const events: Record<string, unknown>[] = []
  const host = createAgenticHost({
    registry, adapter, host: port, workspace: WORKSPACE, onEvent: (event) => events.push(event),
  })
  await host.ready
  t.after(host.mount())
  const sessionId = await port.session.create({ title: '参数测试', workspace: WORKSPACE })
  const call = (args: Record<string, unknown>) => port.callTool('demo_ui_alpha_edit', args, sessionId)
  const draft = { note: '备注' }
  for (const params of [{}, { itemId: ' ' }, { itemId: 'B2' }]) {
    for (const args of [params, { ...params, draft }]) {
      const result = await call(args)
      assert.equal(result.status, 'error')
      assert.equal(result.code, CODES.badDraft)
      assert.match(result.message, /itemId/)
    }
  }
  assert.equal(events.length, 0)
  assert.equal(validated.length, 0)

  const result = await call({ itemId: ' A1 ', extra: '忽略', draft })
  assert.equal(result.status, 'ok')
  assert.deepEqual(validated, [{ itemId: 'A1' }])
  assert.deepEqual(events.map((event) => event.kind), ['proposal'])
  assert.deepEqual(events[0].payload, draft)
})

test('createAgenticHost({ plugins })：新插件不改框架，工具、提示与导航都自动就位', async () => {
  // 1. 起一个宿主：两个插件，事件都记下来
  const port = createTestHostPort()
  const events: any[] = []
  const host = createAgenticHost({
    plugins: baseOptions([pluginOf('alpha', ['alpha.view']), pluginOf('beta', ['beta.view'])]),
    host: port,
    workspace: WORKSPACE,
    onEvent: (event) => {
      events.push(event)
    },
  })
  await host.ready
  const dispose = host.mount()
  const { url, close } = await port.listen()
  try {
    // 2. 检查：两个面各自派生出一个工具，提示段里也都有
    assert.deepEqual(
      host.toolSpecs().map((spec) => spec.name),
      ['demo_ui_alpha_view', 'demo_ui_beta_view'],
    )
    const sessionId = await port.session.create({ title: '插件会话', workspace: WORKSPACE })
    const prompt = port.renderPrompt(sessionId)
    assert.match(prompt, /demo_ui_alpha_view/)
    assert.match(prompt, /demo_ui_beta_view/)

    // 3. 像模型那样调第二个插件的工具 → 事件来自 beta 插件，而不是中央分支
    const result = await port.callTool('demo_ui_beta_view', {}, sessionId)
    const navigate = events.at(-1)
    assert.equal(result.status, 'ok')
    assert.equal(result.data.surface, 'beta.view')
    assert.equal(navigate?.kind, 'navigate')
    assert.deepEqual(navigate?.target, { kind: 'page', view: 'beta.view', params: { from: 'beta' } })

    // 4. 未登记的工具照旧被拒：插件再多也不能凭空发明面
    const unknown = await host.executeTool('demo_ui_gamma_view', {}, { sessionId })
    assert.equal(unknown.status, 'error')
    assert.equal(unknown.code, CODES.unknownSurface)

    // 5. 登记接口读到的是合并后的清单
    const surfaces = await callJson(url, `${host.routes.surfaces}?sessionId=${encodeURIComponent(sessionId)}`)
    assert.deepEqual(
       (surfaces.body.surfaces as any[]).map((surface) => surface.id),
      ['alpha.view', 'beta.view'],
    )
  } finally {
    await dispose()
    await close()
  }
})

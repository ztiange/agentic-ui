// @ts-check
/**
 * 面插件：一个页面功能 = 一个可独立追加的包。
 *
 * 没有这一层时，加一个页面要动三处：登记数组、适配器的 `resolveTarget` 分支、每个壳的
 * `if (view === ...)`。插件把前两处收进包内，壳只剩「按 view 查表」。
 *
 * 一个插件拥有三样东西：
 *
 * - `surfaces`：它登记的面（跨插件 id 唯一，装配期就查）；
 * - `resolveTarget`：只处理自己的面，把要显示的内容随目标一起交给壳；
 * - `readTools`（可选）：本插件贡献的只读事实工具。
 *
 * **落锤（`execute`）故意不在插件里。** 动作来自服务端的任务快照，带着任务与办理对象，
 * 不带着「哪个面」；按面把落锤分给插件既分不准，也会让同一任务的动作散落到多个包里。
 * 落锤仍由域级适配器统一裁决，插件只负责「面 → 页面目标」与展示。
 *
 * 组合器把 N 个插件合成一份 `DomainAdapter`，宿主只声明用哪些插件：
 *
 * ```js
 * const host = createAgenticHost({
 *   plugins: {
 *     namespace: 'greet',
 *     identity, tasks, fingerprintOf,
 *     execute: async () => { throw new AgenticError(409, CODES.domainError, '这一面只读') },
 *     plugins: [createHelloWorldPlugin(), createQuotesPlugin()],
 *   },
 *   host: port,
 *   workspace,
 * })
 * ```
 */
import { AgenticError, CODES } from './protocol.mjs'
import { validateRegistry } from './registry.mjs'

/** @typedef {import('./registry.mjs').Surface} Surface */
/** @typedef {import('./ports.mjs').ReadTool} ReadTool */
/** @typedef {import('./ports.mjs').ResolveContext} ResolveContext */
/** @typedef {import('./ports.mjs').NavigateTarget} NavigateTarget */
/** @typedef {import('./ports.mjs').ExecuteContext} ExecuteContext */
/** @typedef {import('./ports.mjs').ExecuteResult} ExecuteResult */
/** @typedef {import('./ports.mjs').TaskRef} TaskRef */
/** @typedef {import('./ports.mjs').TaskDetail} TaskDetail */
/** @typedef {import('./ports.mjs').BindingRecord} BindingRecord */

/** 插件标识：只用于诊断与去重，不参与线协议，也不进工具名。 */
const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/

/**
 * @typedef {object} SurfacePlugin
 * @property {string} id 插件标识（`hello-world` / `quotes`）；一个组合里唯一
 * @property {Surface[]} surfaces 这个插件拥有的面；`id` 跨插件唯一
 * @property {(ctx: ResolveContext) => Promise<NavigateTarget>} resolveTarget 只处理本插件的面
 * @property {ReadTool[]} [readTools] 本插件贡献的只读工具；名字跨插件唯一
 */

/**
 * 域级设置：所有插件共享一个后端身份、一份任务清单与一个落锤入口。
 *
 * 这不是可选项 —— 一个「会话」有一个任务身份、一个账号、一套落锤规则，
 * 让每个插件各带一份会让绑定键与工具前缀分叉。
 *
 * @typedef {object} SurfacePluginsOptions
 * @property {string} namespace 绑定键与工具名前缀的命名空间
 * @property {() => Promise<{ accountId: string, displayName?: string }>} identity 当前身份
 * @property {{ list: () => Promise<TaskRef[]>, detail: (taskId: string) => Promise<TaskDetail> }} tasks 任务清单与详情
 * @property {(task: TaskRef) => string} fingerprintOf 任务身份指纹
 * @property {(ctx: ExecuteContext) => Promise<ExecuteResult>} execute 落锤：域级，不按面分派
 * @property {(ctx: { binding: BindingRecord, snapshot: TaskDetail | null }) => string} [renderContext] 任务上下文段
 * @property {SurfacePlugin[]} plugins 要组合进来的面插件（至少一个）
 */

/**
 * 校验一个面插件；形状不对在装配期就抛，不等到某次导航才发现。
 *
 * @param {SurfacePlugin} plugin
 * @returns {SurfacePlugin}
 */
export function defineSurfacePlugin(plugin) {
  if (plugin === null || typeof plugin !== 'object') {
    throw badPlugin('面插件必须是对象')
  }
  const id = typeof plugin.id === 'string' ? plugin.id.trim() : ''
  if (!PLUGIN_ID_RE.test(id)) {
    throw badPlugin(`面插件的 id 不合法（小写字母开头，允许 - 与 _ 分段）：${String(plugin.id)}`)
  }
  if (!Array.isArray(plugin.surfaces)) {
    throw badPlugin(`面插件 ${id} 的 surfaces 必须是数组`)
  }
  if (typeof plugin.resolveTarget !== 'function') {
    throw badPlugin(`面插件 ${id} 缺少 resolveTarget`)
  }
  if (plugin.readTools !== undefined) {
    if (!Array.isArray(plugin.readTools)) throw badPlugin(`面插件 ${id} 的 readTools 必须是数组`)
    for (const tool of plugin.readTools) {
      if (tool === null || typeof tool !== 'object') throw badPlugin(`面插件 ${id} 的 readTools 条目必须是对象`)
      if (typeof tool.name !== 'string' || tool.name.trim() === '') {
        throw badPlugin(`面插件 ${id} 的只读工具缺少 name`)
      }
      if (typeof tool.description !== 'string' || tool.description.trim() === '') {
        throw badPlugin(`面插件 ${id} 的只读工具 ${tool.name} 缺少 description`)
      }
      if (typeof tool.execute !== 'function') {
        throw badPlugin(`面插件 ${id} 的只读工具 ${tool.name} 缺少 execute`)
      }
    }
  }
  return plugin
}

/**
 * 把 N 个面插件组合成一份登记 + 一个域适配器。
 *
 * 组合只做三件事：认领（面 → 归属插件）、合并（只读工具）、分派（`resolveTarget` 按面回插件）。
 * 面 id 冲突、只读工具重名都在这里失败 —— 加插件时最容易犯的错，要在启动时报出来。
 *
 * @param {SurfacePluginsOptions} options
 * @returns {{
 *   adapter: import('./ports.mjs').DomainAdapter,
 *   registry: Surface[],
 *   owners: Map<string, SurfacePlugin>,
 * }}
 */
export function composeSurfacePlugins(options) {
  if (options === null || typeof options !== 'object') {
    throw badPlugin('插件组合的选项必须是对象')
  }
  const namespace = typeof options.namespace === 'string' ? options.namespace.trim() : ''
  if (namespace === '') throw badPlugin('插件组合必须给 namespace')
  requireFunction(options.identity, '插件组合.identity')
  const tasks = options.tasks
  if (tasks === null || typeof tasks !== 'object') throw badPlugin('插件组合.tasks 必须是对象')
  requireFunction(tasks.list, '插件组合.tasks.list')
  requireFunction(tasks.detail, '插件组合.tasks.detail')
  requireFunction(options.fingerprintOf, '插件组合.fingerprintOf')
  requireFunction(options.execute, '插件组合.execute')
  if (options.renderContext !== undefined) requireFunction(options.renderContext, '插件组合.renderContext')

  const plugins = options.plugins
  if (!Array.isArray(plugins) || plugins.length === 0) {
    throw badPlugin('插件组合至少要有一个面插件')
  }

  /** @type {Map<string, SurfacePlugin>} */
  const owners = new Map()
  /** @type {Surface[]} */
  const surfaces = []
  /** @type {ReadTool[]} */
  const readTools = []
  /** @type {Set<string>} */
  const pluginIds = new Set()
  /** @type {Set<string>} */
  const readToolNames = new Set()

  for (const plugin of plugins) {
    const item = defineSurfacePlugin(plugin)
    if (pluginIds.has(item.id)) throw badPlugin(`面插件 id 重复：${item.id}`)
    pluginIds.add(item.id)
    for (const surface of item.surfaces) {
      const id = surface === null || typeof surface !== 'object' ? '' : String(surface.id ?? '')
      const owner = owners.get(id)
      if (owner !== undefined) {
        throw badPlugin(`面 ${id || '(空)'} 被两个插件同时认领：${owner.id} 与 ${item.id}`)
      }
      owners.set(id, item)
      surfaces.push(surface)
    }
    for (const tool of item.readTools ?? []) {
      if (readToolNames.has(tool.name)) throw badPlugin(`只读工具重名：${tool.name}`)
      readToolNames.add(tool.name)
      readTools.push(tool)
    }
  }

  // 面自身的形状（id 格式、字段声明、标题与意图）由登记层统一校验，插件不另写一套
  validateRegistry(surfaces)

  /** @type {import('./ports.mjs').DomainAdapter} */
  const adapter = {
    namespace,
    identity: options.identity,
    tasks: options.tasks,
    fingerprintOf: options.fingerprintOf,
    resolveTarget: async (ctx) => {
      const owner = owners.get(ctx.surface.id)
      if (owner === undefined) {
        // registry 与 owners 分叉只可能是有人在组合之后改了登记数组
        throw new AgenticError(500, CODES.badPlugin, `面 ${ctx.surface.id} 没有归属插件`)
      }
      return owner.resolveTarget(ctx)
    },
    execute: options.execute,
  }
  if (options.renderContext !== undefined) adapter.renderContext = options.renderContext
  if (readTools.length > 0) adapter.readTools = readTools

  return { adapter, registry: surfaces, owners }
}

/**
 * @param {unknown} value
 * @param {string} where
 */
function requireFunction(value, where) {
  if (typeof value !== 'function') throw badPlugin(`${where} 必须是函数`)
}

/**
 * @param {string} message
 * @returns {AgenticError}
 */
function badPlugin(message) {
  return new AgenticError(500, CODES.badPlugin, message)
}

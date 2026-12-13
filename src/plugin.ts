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
 * 页面插件可直接交给 createAgenticUI。需要工作流时，composeSurfacePlugins
 * 为同一份登记补充任务、指纹和执行器，交给 createAgenticHost。
 */
import { AgenticError, CODES } from './protocol.ts'
import type { DomainAdapter } from './ports.ts'
import { validateRegistry } from './registry.ts'

export type Surface = import('./registry.ts').Surface

export type ReadTool = import('./ports.ts').ReadTool

export type ResolveContext = import('./ports.ts').ResolveContext

export type NavigateTarget = import('./ports.ts').NavigateTarget

export type ExecuteContext = import('./ports.ts').ExecuteContext

export type ExecuteResult = import('./ports.ts').ExecuteResult

export type TaskRef = import('./ports.ts').TaskRef

export type TaskDetail = import('./ports.ts').TaskDetail

export type BindingRecord = import('./ports.ts').BindingRecord


/** 插件标识：只用于诊断与去重，不参与线协议，也不进工具名。 */
const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/

export interface SurfacePlugin {
  /** 插件标识（`hello-world` / `quotes`）；一个组合里唯一 */
  id: string
  /** 这个插件拥有的面；`id` 跨插件唯一 */
  surfaces: Surface[]
  /** 只处理本插件的面 */
  resolveTarget: (ctx: ResolveContext) => Promise<NavigateTarget>
  /** 本插件贡献的只读工具；名字跨插件唯一 */
  readTools?: ReadTool[]
  /** 构建时核对客户端入口。旧视图用 null 标明尚无输出契约。 */
  renderers?: Record<string, import('./schema.ts').Schema | null>
}


// 与直接传入 adapter 共用领域端口。只有导航和查询由页面插件提供。
export interface SurfacePluginsOptions extends Omit<DomainAdapter, 'resolveTarget' | 'readTools'> {
  plugins: SurfacePlugin[]
}

/**
 * 校验一个面插件；形状不对在装配期就抛，不等到某次导航才发现。
 */
export function defineSurfacePlugin(plugin: SurfacePlugin): SurfacePlugin {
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
 */
export function composeSurfacePlugins(options: SurfacePluginsOptions): { adapter: DomainAdapter, registry: Surface[], owners: Map<string, SurfacePlugin>, } {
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
  if (options.validateDraft !== undefined) requireFunction(options.validateDraft, '插件组合.validateDraft')
  if (options.renderContext !== undefined) requireFunction(options.renderContext, '插件组合.renderContext')

  const { registry, owners, resolveTarget, readTools } = collectPlugins(options.plugins)
  const adapter: DomainAdapter = {
    namespace,
    identity: options.identity,
    tasks: options.tasks,
    fingerprintOf: options.fingerprintOf,
    resolveTarget,
    execute: options.execute,
  }
  if (options.validateDraft !== undefined) adapter.validateDraft = options.validateDraft
  if (options.renderContext !== undefined) adapter.renderContext = options.renderContext
  if (readTools.length > 0) adapter.readTools = readTools
  return { adapter, registry, owners }
}

/** 两个入口共享同一套归属检查和分派规则。 */
export function collectPlugins(plugins: SurfacePlugin[]) {
  if (!Array.isArray(plugins) || plugins.length === 0) {
    throw badPlugin('插件组合至少要有一个面插件')
  }

  const owners: Map<string, SurfacePlugin> = new Map()
  const surfaces: Surface[] = []
  const readTools: ReadTool[] = []
  const pluginIds: Set<string> = new Set()
  const readToolNames: Set<string> = new Set()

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

  async function resolveTarget(ctx: ResolveContext) {
    const owner = owners.get(ctx.surface.id)
    if (owner === undefined) {
      throw new AgenticError(500, CODES.badPlugin, `面 ${ctx.surface.id} 没有归属插件`)
    }
    return owner.resolveTarget(ctx)
  }
  return { registry: surfaces, owners, resolveTarget, readTools }
}

function requireFunction(value: unknown, where: string) {
  if (typeof value !== 'function') throw badPlugin(`${where} 必须是函数`)
}

function badPlugin(message: string): AgenticError {
  return new AgenticError(500, CODES.badPlugin, message)
}

/** 能力契约。业务端的引用只在服务端使用，能力无需了解会话宿主和任务。 */
import type { Schema } from './schema.ts'
import type { Path } from './form/types.ts'
export type Fields = Record<string, unknown>
type MaybePromise<T> = T | Promise<T>

export interface ActionOffer {
  actionId: string
  writable: readonly string[]
  requiresConfirmation?: boolean
}
export interface Binding {
  targetRef: string
  revision: string
  offers: readonly ActionOffer[]
}
export type ReadContext = { actorId: string, entryRef?: string }
export type WriteContext = {
  actorId: string
  targetRef: string
  actionId: string
  expectedRevision: string
  submissionId: string
  credential?: string
}
export type ExecuteResult<O> =
  | { state: 'committed', data: O }
  | { state: 'pending', summary: string, credential: string, expiresAt?: number }
  | { state: 'conflict' | 'rejected', reason: string }

export interface Resolver<I extends Fields, D extends Fields> {
  input: Schema<I>
  output: Schema<D>
  resolve(input: I, ctx: ReadContext): MaybePromise<{ data: D, binding?: Binding }>
}
export interface Executor<I extends Fields, O extends Fields> {
  input: Schema<I>
  output: Schema<O>
  execute(input: I, ctx: WriteContext): MaybePromise<ExecuteResult<O>>
}
export interface Action<I extends Fields = Fields, O extends Fields = Fields> {
  id: string
  label: string
  inputFrom(fields: Fields): I
  executor: Executor<I, O>
}

export type RendererDeclaration =
  | { type: 'custom', id: string }
  | { type: 'openui' }
export type SurfacePlacement = 'conversation' | 'workspace'
export interface FilterOption {
  label: string
  value: string | number
}
export interface FilterDeclaration {
  label: string
  options: readonly FilterOption[]
}
/** 从只读结果中的真实行派生受控导航；模型不能指定目标工具或业务对象。 */
export interface RowLink {
  id: string
  label: string
  source: string
  targetTool: string
  argsFromRow: Readonly<Record<string, string>>
}

interface SurfaceBase<D extends Fields> {
  id: string
  title: string
  /** 旧版定制视图入口；等价于 renderer: { type: 'custom', id }。 */
  rendererId?: string
  renderer?: RendererDeclaration
  placement?: SurfacePlacement
  dataSchema: Schema<D>
  selection?: { noun: string, max?: number }
  filters?: Readonly<Record<string, FilterDeclaration>>
  rowLinks?: readonly RowLink[]
}
export interface View<D extends Fields = Fields> extends SurfaceBase<D> {
  kind: 'view'
}
export interface Form<D extends Fields = Fields> extends SurfaceBase<D> {
  kind: 'form'
  fields: Schema
  agentFields: readonly string[]
  /** 新协作路径明确声明的可读路径；未声明的旧插件不会暴露未提交输入。 */
  readable?: readonly Path[]
  /** 可建议路径；缺省沿用 agentFields 的顶层字段。 */
  suggestible?: readonly Path[]
  /** 建议目标依赖字段，用于检测联动变化。 */
  dependencies?: Readonly<Record<Path, readonly Path[]>>
  actions: readonly Action[]
}
export type Surface<D extends Fields = Fields> = View<D> | Form<D>

/** 新旧声明归一化。目录校验会先拒绝相互冲突的字段。 */
export function rendererOf(surface: Surface): RendererDeclaration {
  if (surface.renderer) return surface.renderer
  if (surface.rendererId) return { type: 'custom', id: surface.rendererId }
  throw new TypeError(surface.id + ' 缺少渲染声明')
}

export function placementOf(surface: Surface): SurfacePlacement {
  return surface.placement ?? 'workspace'
}

export function isOpenUIConversation(surface?: Surface): boolean {
  return surface?.kind === 'view' && rendererOf(surface).type === 'openui' &&
    placementOf(surface) === 'conversation'
}
export type ToolRef<I extends Fields> = {
  readonly id: string
  readonly resolver: Pick<Resolver<I, Fields>, 'input'>
}
export interface Tool<I extends Fields = Fields, D extends Fields = Fields> {
  id: string
  description: string
  resolver: Resolver<I, D>
  surface?: Surface<D>
  /** 只读工具可在会话内展示交互回答，客户端按工具 ID 匹配。 */
  answer?: {
    prompt(inputSchema: Fields, mode: 'chat' | 'demo'): string
    demo?: { title: string, question: string, program: string, args?: Fields }
  }
  toAgent(data: D): Fields
}
export interface Application {
  id: string
  name: string
  description?: string
  skills?: readonly string[]
  capabilities: readonly Capability[]
}
export interface Capability {
  id: string
  tools: readonly Tool[]
}

// 用定义处的 schema 推导输入和输出。业务取数、执行以及显示三者独立。
export function defineTool<I extends Fields, D extends Fields>(tool: Tool<I, D>): Tool<I, D> {
  return tool
}
export function defineAction<I extends Fields, O extends Fields>(action: Action<I, O>): Action<I, O> {
  return action
}
export function defineCapability<const P extends Capability>(capability: P): P { return capability }
export function defineApplication<const A extends Application>(application: A): A { return application }

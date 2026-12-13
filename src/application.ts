/** 能力契约。业务端的引用只在服务端使用，能力无需了解会话宿主和任务。 */
import type { Schema } from './schema.ts'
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

interface SurfaceBase<D extends Fields> {
  id: string
  title: string
  rendererId: string
  dataSchema: Schema<D>
  selection?: { noun: string, max?: number }
}
export interface View<D extends Fields = Fields> extends SurfaceBase<D> {
  kind: 'view'
}
export interface Form<D extends Fields = Fields> extends SurfaceBase<D> {
  kind: 'form'
  fields: Schema
  agentFields: readonly string[]
  actions: readonly Action[]
}
export type Surface<D extends Fields = Fields> = View<D> | Form<D>
export type ToolRef<I extends Fields> = {
  readonly id: string
  readonly resolver: Pick<Resolver<I, Fields>, 'input'>
}
export interface Tool<I extends Fields = Fields, D extends Fields = Fields> {
  id: string
  description: string
  resolver: Resolver<I, D>
  surface?: Surface<D>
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

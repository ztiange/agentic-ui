import { AgenticError } from './protocol.ts'

export type SessionProfile = {
  context: Record<string, unknown>
  skills: readonly string[]
  tools: readonly string[]
}
export type Scope = { type: string, id: string }
export type SessionRef = { sessionId: string, scope?: Scope }
export type ToolCall = { toolId: string, args: Record<string, unknown>, callId?: string }
export type ScopedSessionSpec = {
  scope: Scope
  profile: SessionProfile
  title: string
  entry?: ToolCall & { entryRef?: string }
}

export interface KV {
  get: (key: string) => unknown
  put: (key: string, value: unknown) => Promise<void>
  entries: () => Array<[string, unknown]>
  size: number
  close: () => Promise<void>
}

/** null 表示未接入。工具授权按 Tool.id 声明。 */
export interface SessionPolicy {
  /** 只有能挂载回答视图的会话才注入卡片生成规则。 */
  interactiveAnswers?: boolean
  tools: 'all' | readonly string[]
  actions?: readonly string[]
}

export interface SessionPort {
  /** 宿主按可信会话身份提供配置，供同步 prompt 与工具分派共享。 */
  policyFor: (sessionId: string) => SessionPolicy | null
  /** 在请求通过 HTTP 栅栏后，核对当前访问者与会话的归属。 */
  canAccess: (req: any, sessionId: string, accountId: string) => boolean
  /** 新建会话，返回会话 id */
  create: (input: { title: string, workspace: string, profile?: SessionProfile }) => Promise<string>
  /** 从宿主的工具执行上下文里取当前会话 id */
  currentOf: (exec: unknown) => string|null
}

export interface ToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>, exec: unknown) => Promise<unknown>
}

export interface ToolsPort {
  register: (spec: ToolSpec) => void
  /** 收窄模型可见的工具面 */
  restrict: (catalog: string[], forSession: (sessionId: string) => string[]) => void
}

export interface PromptSection {
  name: string
  order: number
  /** 宿主在模型生成前可等待的准备步骤；跨端等待不能占用会话串行队列。 */
  prepare?: (context: PromptContext) => void | Promise<void>
  /** 同步渲染；宿主负责把上下文映射成 sessionId */
  text: (context: PromptContext) => string
}

export interface PromptContext {
  sessionId: string | null
  /** 当前消息或请求的可靠关联标识。 */
  contextRef?: string
  messageId?: string
}

export interface PromptPort {
  register: (section: PromptSection) => void
}

export interface HttpPort {
  /** 挂路由，返回卸载函数 */
  route: (prefix: string, handler: (req: any, res: any) => Promise<void>) => () => void
  /** 栅栏；返回 true 表示这次请求已被拒绝，框架不再处理 */
  fence: (req: any, res: any) => boolean
}

export interface StorePort {
  open: (spec: { name: string, version: number }) => Promise<KV>
}


export interface UIHostPort {
  session: Omit<SessionPort, 'create'> & Partial<Pick<SessionPort, 'create'>>
  tools: ToolsPort
  prompt: PromptPort
  http: HttpPort
  store?: StorePort
}

export function validateUIHostPort(port: unknown): UIHostPort {
  const item = requireObject(port, '宿主端口')
  const session = requireObject(item.session, '宿主端口.session')
  requireFunction(session.currentOf, '宿主端口.session.currentOf')
  requireFunction(session.policyFor, '宿主端口.session.policyFor')
  requireFunction(session.canAccess, '宿主端口.session.canAccess')
  if (session.create !== undefined) requireFunction(session.create, '宿主端口.session.create')
  if (item.store !== undefined) requireFunction(requireObject(item.store, '宿主端口.store').open, '宿主端口.store.open')
  const tools = requireObject(item.tools, '宿主端口.tools')
  requireFunction(tools.register, '宿主端口.tools.register')
  requireFunction(tools.restrict, '宿主端口.tools.restrict')
  const prompt = requireObject(item.prompt, '宿主端口.prompt')
  requireFunction(prompt.register, '宿主端口.prompt.register')
  const http = requireObject(item.http, '宿主端口.http')
  requireFunction(http.route, '宿主端口.http.route')
  requireFunction(http.fence, '宿主端口.http.fence')
  return port as UIHostPort
}

function requireObject(value: unknown, where: string): Record<string, any> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AgenticError(500, 'bad-port', `${where} 必须是对象`)
  }
  return  (value as Record<string, any>)
}

function requireFunction(value: unknown, where: string): void {
  if (typeof value !== 'function') throw new AgenticError(500, 'bad-port', `${where} 必须是函数`)
}

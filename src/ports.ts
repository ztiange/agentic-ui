/**
 * 端口：框架与两侧的接缝。
 *
 * - **宿主端口**：UIHostPort 提供已有会话、工具注册、提示段与 HTTP。工作流使用
 *   HostPort，额外要求创建会话和存储绑定的能力。
 * - **领域适配器（DomainAdapter）**：业务域交给框架的东西。身份、任务清单与详情、导航目标解析、
 *   草稿校验、落锤执行、上下文段。框架不知道任何业务概念，也不替业务裁决。
 *
 * 两条边界共同保证一件事：模型与浏览器传来的标识只用于定位，授权始终由业务后端裁决。
 */
import { AgenticError } from './protocol.ts'

export type ObjectRef = { type: string, id: string }

export interface TaskRef {
  /** 不透明字符串；框架不假设它是自增整数 */
  id: string
  /** 任务类型 */
  type: string
  /** 任务名（也用作会话标题） */
  title: string
  status: string|null
  /** 任务生成时间 */
  since: string|null
  /** 这条任务该对哪个对象办理 */
  target: ObjectRef|null
}

export interface TaskAction {
  /** 动作名（服务端此刻给的） */
  action: string
  label?: string
  requiresConfirmation?: boolean
}

export interface TaskDetail {
  task: TaskRef
  target: ObjectRef|null
  /** 服务端算好的可办动作；模型与框架都不从状态推断 */
  actions: TaskAction[]
  /** 读不到或办不了时说明卡在哪 */
  blockedReason: string|null
  /** 业务事实，原样透传 */
  facts: Record<string, unknown>
  /** 读取时点 */
  asOf: string
}

export interface NavigateTarget {
  kind: 'task'|'page'|'object'
  taskId?: string
  objectType?: string
  objectId?: string
  /** 领域自己的视图标识（框架不解释） */
  view?: string
  /** 领域自己的参数（框架不解释） */
  params?: Record<string, unknown>
}

export interface Confirmation {
  /** 摆给人看的摘要；内容由业务后端生成 */
  summary: Record<string, unknown>
  /** 后端确认凭据；框架摘掉它，只发一次性句柄 */
  credential: string
  expiresAt?: string
}

export type ExecuteResult = { ok: true, data: unknown } | { ok: false, needConfirmation: true, confirmation: Confirmation }

export interface ResolveContext {
  sessionId: string
  surface: import('./registry.ts').Surface
  /** 打开界面和推送草稿共用的已清洗参数 */
  params: Record<string, unknown>
  binding: BindingRecord|null
  detail: TaskDetail|null
}

export interface ValidateDraftContext extends ResolveContext {
  /** 框架按声明清洗后的草稿 */
  draft: Record<string, unknown>
}

export interface ExecuteContext {
  sessionId: string
  action: string
  target: ObjectRef
  /** 落锤输入（由领域校验，框架不猜形状） */
  input: Record<string, unknown>
  /** 确认凭据；首次调用为 undefined */
  credential: string|undefined
  offered: TaskAction
  /** 保留能力：本期恒为 undefined */
  idempotencyKey: string|undefined
}

export interface ReadToolContext {
  sessionId: string
  accountId: string
}

export interface ReadTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>, ctx: ReadToolContext) => Promise<unknown>
}

export interface DomainAdapter {
  /** 绑定键与工具前缀的命名空间 */
  namespace: string
  /** 当前身份；不查网络就拿不到时如实失败 */
  identity: () => Promise<{ accountId: string, displayName?: string }>
  tasks: { list(): Promise<TaskRef[]>, detail(taskId: string): Promise<TaskDetail> }
  /** 任务身份指纹；哪些字段构成身份是领域判断 */
  fingerprintOf: (task: TaskRef) => string
  /** 导航目标解析 */
  resolveTarget: (ctx: ResolveContext) => Promise<NavigateTarget>
  /** 跨字段校验 */
  validateDraft?: (ctx: ValidateDraftContext) => Promise<Record<string, unknown>>
  /** 落锤；两段式确认由它实现 */
  execute: (ctx: ExecuteContext) => Promise<ExecuteResult>
  /** 任务上下文段 */
  renderContext?: (ctx: { binding: BindingRecord, snapshot: TaskDetail|null }) => string
  /** 只读事实工具；框架只注册这一类领域工具，没有写工具入口 */
  readTools?: ReadTool[]
}

export interface BindingRecord {
  namespace: string
  accountId: string
  taskId: string
  fingerprint: string
  label: string
  defaultSessionId: string
  sessions: { sessionId: string, origin: 'ensure'|'new', createdAt: string }[]
  supersededFingerprint: string|null
  workspace: string
  createdAt: string
  updatedAt: string
}

export interface KV {
  get: (key: string) => unknown
  put: (key: string, value: unknown) => Promise<void>
  entries: () => Array<[string, unknown]>
  size: number
  close: () => Promise<void>
}

/** null 表示未接入。明确授权的工具名取自最终的 toolPrefix。 */
export interface SessionPolicy {
  tools: 'all' | readonly string[]
}

export interface SessionPort {
  /** 宿主按可信会话身份提供配置，供同步 prompt 与工具分派共享。 */
  policyFor: (sessionId: string) => SessionPolicy | null
  /** 在请求通过 HTTP 栅栏后，核对当前访问者与会话的归属。 */
  canAccess: (req: any, sessionId: string, accountId: string) => boolean
  /** 新建会话，返回会话 id */
  create: (input: { title: string, workspace: string }) => Promise<string>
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
  /** 同步渲染；宿主负责把上下文映射成 sessionId */
  text: (context: { sessionId: string | null }) => string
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

export interface SubprocessPort {
  run: (argv: string[]) => Promise<{ code: number, stdout: string, stderr: string }>
}

/** 只读运行时使用已有会话。创建会话和持久化绑定由需要它们的宿主负责。 */
export interface UIHostPort {
  session: Omit<SessionPort, 'create'>
  tools: ToolsPort
  prompt: PromptPort
  http: HttpPort
}

export interface HostPort extends UIHostPort {
  session: SessionPort
  store: StorePort
  /** 可选：领域要跑外部命令时才用 */
  subprocess?: SubprocessPort
}


/**
 * 校验领域适配器：装配期就查，缺端口立刻报错。
 */
export function validateDomainAdapter(adapter: unknown): DomainAdapter {
  const item = requireObject(adapter, '领域适配器')
  requireString(item.namespace, '领域适配器.namespace')
  requireFunction(item.identity, '领域适配器.identity')
  const tasks = requireObject(item.tasks, '领域适配器.tasks')
  requireFunction(tasks.list, '领域适配器.tasks.list')
  requireFunction(tasks.detail, '领域适配器.tasks.detail')
  requireFunction(item.fingerprintOf, '领域适配器.fingerprintOf')
  requireFunction(item.resolveTarget, '领域适配器.resolveTarget')
  requireFunction(item.execute, '领域适配器.execute')
  if (item.validateDraft !== undefined) requireFunction(item.validateDraft, '领域适配器.validateDraft')
  if (item.renderContext !== undefined) requireFunction(item.renderContext, '领域适配器.renderContext')
  if (item.readTools !== undefined) {
    if (!Array.isArray(item.readTools)) throw new AgenticError(500, 'bad-adapter', '领域适配器.readTools 必须是数组')
    for (const tool of item.readTools) {
      const spec = requireObject(tool, '领域适配器.readTools 的条目')
      requireString(spec.name, '只读工具.name')
      requireString(spec.description, `只读工具 ${String(spec.name)}.description`)
      requireFunction(spec.execute, `只读工具 ${String(spec.name)}.execute`)
    }
  }
  return  (adapter as DomainAdapter)
}

/**
 * 校验宿主端口。
 */
export function validateUIHostPort(port: unknown): UIHostPort {
  const item = requireObject(port, '宿主端口')
  const session = requireObject(item.session, '宿主端口.session')
  requireFunction(session.currentOf, '宿主端口.session.currentOf')
  requireFunction(session.policyFor, '宿主端口.session.policyFor')
  requireFunction(session.canAccess, '宿主端口.session.canAccess')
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

export function validateHostPort(port: unknown): HostPort {
  validateUIHostPort(port)
  const item = port as HostPort
  requireFunction(item.session.create, '宿主端口.session.create')
  const store = requireObject(item.store, '宿主端口.store')
  requireFunction(store.open, '宿主端口.store.open')
  if (item.subprocess !== undefined) requireFunction(requireObject(item.subprocess, '宿主端口.subprocess').run, '宿主端口.subprocess.run')
  return  (port as HostPort)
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

function requireString(value: unknown, where: string): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AgenticError(500, 'bad-port', `${where} 必须是非空字符串`)
  }
}

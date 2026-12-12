// @ts-check
/**
 * 端口：框架与两侧的接缝。
 *
 * - **宿主端口（HostPort）**：框架对运行时的全部要求。会话、工具注册、prompt 段、HTTP 路由与栅栏、
 *   存储。DSH 只是其中一个实现；换成别的宿主（自研壳、别的 agent 运行时）只需实现这组端口。
 * - **领域适配器（DomainAdapter）**：业务域交给框架的东西。身份、任务清单与详情、导航目标解析、
 *   草稿校验、落锤执行、上下文段。框架不知道任何业务概念，也不替业务裁决。
 *
 * 两条边界共同保证一件事：模型与浏览器传来的标识只用于定位，授权始终由业务后端裁决。
 */
import { AgenticError } from './protocol.mjs'

/**
 * @typedef {{ type: string, id: string }} ObjectRef
 *
 * @typedef {object} TaskRef
 * @property {string} id 不透明字符串；框架不假设它是自增整数
 * @property {string} type 任务类型
 * @property {string} title 任务名（也用作会话标题）
 * @property {string|null} status
 * @property {string|null} since 任务生成时间
 * @property {ObjectRef|null} target 这条任务该对哪个对象办理
 *
 * @typedef {object} TaskAction
 * @property {string} action 动作名（服务端此刻给的）
 * @property {string} [label]
 * @property {boolean} [requiresConfirmation]
 *
 * @typedef {object} TaskDetail
 * @property {TaskRef} task
 * @property {ObjectRef|null} target
 * @property {TaskAction[]} actions 服务端算好的可办动作；模型与框架都不从状态推断
 * @property {string|null} blockedReason 读不到或办不了时说明卡在哪
 * @property {Record<string, unknown>} facts 业务事实，原样透传
 * @property {string} asOf 读取时点
 *
 * @typedef {object} NavigateTarget
 * @property {'task'|'page'|'object'} kind
 * @property {string} [taskId]
 * @property {string} [objectType]
 * @property {string} [objectId]
 * @property {string} [view] 领域自己的视图标识（框架不解释）
 * @property {Record<string, unknown>} [params] 领域自己的参数（框架不解释）
 *
 * @typedef {object} Confirmation
 * @property {Record<string, unknown>} summary 摆给人看的摘要；内容由业务后端生成
 * @property {string} credential 后端确认凭据；框架摘掉它，只发一次性句柄
 * @property {string} [expiresAt]
 *
 * @typedef {{ ok: true, data: unknown } | { ok: false, needConfirmation: true, confirmation: Confirmation }} ExecuteResult
 *
 * @typedef {object} ResolveContext
 * @property {string} sessionId
 * @property {import('./registry.mjs').Surface} surface
 * @property {Record<string, unknown>} params 清洗后的导航参数
 * @property {BindingRecord|null} binding
 * @property {TaskDetail|null} detail
 *
 * @typedef {object} ValidateDraftContext
 * @property {string} sessionId
 * @property {import('./registry.mjs').Surface} surface
 * @property {Record<string, unknown>} draft 框架按声明清洗后的草稿
 * @property {BindingRecord|null} binding
 * @property {TaskDetail|null} detail
 *
 * @typedef {object} ExecuteContext
 * @property {string} sessionId
 * @property {string} action
 * @property {ObjectRef} target
 * @property {Record<string, unknown>} input 落锤输入（由领域校验，框架不猜形状）
 * @property {string|undefined} credential 确认凭据；首次调用为 undefined
 * @property {TaskAction} offered
 * @property {string|undefined} idempotencyKey 保留能力：本期恒为 undefined
 *
 * @typedef {object} ReadToolContext
 * @property {string} sessionId
 * @property {string} accountId
 *
 * @typedef {object} ReadTool
 * @property {string} name
 * @property {string} description
 * @property {Record<string, unknown>} parameters
 * @property {(args: Record<string, unknown>, ctx: ReadToolContext) => Promise<unknown>} execute
 *
 * @typedef {object} DomainAdapter
 * @property {string} namespace 绑定键与工具前缀的命名空间
 * @property {() => Promise<{ accountId: string, displayName?: string }>} identity 当前身份；不查网络就拿不到时如实失败
 * @property {{ list(): Promise<TaskRef[]>, detail(taskId: string): Promise<TaskDetail> }} tasks
 * @property {(task: TaskRef) => string} fingerprintOf 任务身份指纹；哪些字段构成身份是领域判断
 * @property {(ctx: ResolveContext) => Promise<NavigateTarget>} resolveTarget 导航目标解析
 * @property {(ctx: ValidateDraftContext) => Promise<Record<string, unknown>>} [validateDraft] 跨字段校验
 * @property {(ctx: ExecuteContext) => Promise<ExecuteResult>} execute 落锤；两段式确认由它实现
 * @property {(ctx: { binding: BindingRecord, snapshot: TaskDetail|null }) => string} [renderContext] 任务上下文段
 * @property {ReadTool[]} [readTools] 只读事实工具；框架只注册这一类领域工具，没有写工具入口
 *
 * @typedef {object} BindingRecord
 * @property {string} namespace
 * @property {string} accountId
 * @property {string} taskId
 * @property {string} fingerprint
 * @property {string} label
 * @property {string} defaultSessionId
 * @property {{ sessionId: string, origin: 'ensure'|'new', createdAt: string }[]} sessions
 * @property {string|null} supersededFingerprint
 * @property {string} workspace
 * @property {string} createdAt
 * @property {string} updatedAt
 *
 * @typedef {object} KV
 * @property {(key: string) => unknown} get
 * @property {(key: string, value: unknown) => Promise<void>} put
 * @property {() => Array<[string, unknown]>} entries
 * @property {number} size
 * @property {() => Promise<void>} close
 *
 * @typedef {object} SessionPort
 * @property {(input: { title: string, workspace: string }) => Promise<string>} create 新建会话，返回会话 id
 * @property {(exec: unknown) => string|null} currentOf 从宿主的工具执行上下文里取当前会话 id
 *
 * @typedef {object} ToolSpec
 * @property {string} name
 * @property {string} description
 * @property {Record<string, unknown>} parameters
 * @property {(args: Record<string, unknown>, exec: unknown) => Promise<unknown>} execute
 *
 * @typedef {object} ToolsPort
 * @property {(spec: ToolSpec) => void} register
 * @property {(allow: string[]) => void} restrict 收窄模型可见的工具面
 *
 * @typedef {object} PromptSection
 * @property {string} name
 * @property {number} order
 * @property {(context: { sessionId: string | null }) => string} text 同步渲染；宿主负责把上下文映射成 sessionId
 *
 * @typedef {object} PromptPort
 * @property {(section: PromptSection) => void} register
 *
 * @typedef {object} HttpPort
 * @property {(prefix: string, handler: (req: any, res: any) => Promise<void>) => () => void} route 挂路由，返回卸载函数
 * @property {(req: any, res: any) => boolean} fence 栅栏；返回 true 表示这次请求已被拒绝，框架不再处理
 *
 * @typedef {object} StorePort
 * @property {(spec: { name: string, version: number }) => Promise<KV>} open
 *
 * @typedef {object} SubprocessPort
 * @property {(argv: string[]) => Promise<{ code: number, stdout: string, stderr: string }>} run
 *
 * @typedef {object} HostPort
 * @property {SessionPort} session
 * @property {ToolsPort} tools
 * @property {PromptPort} prompt
 * @property {HttpPort} http
 * @property {StorePort} store
 * @property {SubprocessPort} [subprocess] 可选：领域要跑外部命令时才用
 */

/**
 * 校验领域适配器：装配期就查，缺端口立刻报错。
 * @param {unknown} adapter
 * @returns {DomainAdapter}
 */
export function validateDomainAdapter(adapter) {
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
  return /** @type {DomainAdapter} */ (adapter)
}

/**
 * 校验宿主端口。
 * @param {unknown} port
 * @returns {HostPort}
 */
export function validateHostPort(port) {
  const item = requireObject(port, '宿主端口')
  const session = requireObject(item.session, '宿主端口.session')
  requireFunction(session.create, '宿主端口.session.create')
  requireFunction(session.currentOf, '宿主端口.session.currentOf')
  const tools = requireObject(item.tools, '宿主端口.tools')
  requireFunction(tools.register, '宿主端口.tools.register')
  requireFunction(tools.restrict, '宿主端口.tools.restrict')
  const prompt = requireObject(item.prompt, '宿主端口.prompt')
  requireFunction(prompt.register, '宿主端口.prompt.register')
  const http = requireObject(item.http, '宿主端口.http')
  requireFunction(http.route, '宿主端口.http.route')
  requireFunction(http.fence, '宿主端口.http.fence')
  const store = requireObject(item.store, '宿主端口.store')
  requireFunction(store.open, '宿主端口.store.open')
  if (item.subprocess !== undefined) requireFunction(requireObject(item.subprocess, '宿主端口.subprocess').run, '宿主端口.subprocess.run')
  return /** @type {HostPort} */ (port)
}

/**
 * @param {unknown} value
 * @param {string} where
 * @returns {Record<string, any>}
 */
function requireObject(value, where) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AgenticError(500, 'bad-port', `${where} 必须是对象`)
  }
  return /** @type {Record<string, any>} */ (value)
}

/**
 * @param {unknown} value
 * @param {string} where
 * @returns {void}
 */
function requireFunction(value, where) {
  if (typeof value !== 'function') throw new AgenticError(500, 'bad-port', `${where} 必须是函数`)
}

/**
 * @param {unknown} value
 * @param {string} where
 * @returns {void}
 */
function requireString(value, where) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AgenticError(500, 'bad-port', `${where} 必须是非空字符串`)
  }
}

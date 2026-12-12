// @ts-check
/**
 * 框架线协议 v2：路由表、事件名、错误码与保留能力。
 *
 * 这里只有领域无关的东西：框架自己提供哪些路径、推哪些事件、拒绝时用什么 code。
 * 业务的读写路径不在此表 —— 那些由领域自己注册，框架不替任何域发明入口。
 *
 * 版本约定：`PROTOCOL_VERSION` 在 `GET /status` 握手时回给 UI；UI 与 host 版本不一致即拒绝
 * （`protocol-mismatch`），不做「能跑就先跑」的降级 —— 协议漂移会让导航与提案静默错读。
 */

/** 协议版本。任何线形状变化都要递增，并同步契约测试。 */
export const PROTOCOL_VERSION = 2

/**
 * 框架固定路由（相对 prefix，不带前导斜杠）。
 *
 * 领域业务路由不在此表：领域自己注册到同一个 prefix 或别的 prefix 都可以。
 */
export const ROUTE_PATHS = Object.freeze({
  status: 'status',
  surfaces: 'surfaces',
  tasks: 'tasks',
  select: 'select',
  bind: 'bind',
  bindings: 'bindings',
  events: 'events',
  navigateAck: 'navigate/ack',
  proposalsSettle: 'proposals/settle',
  confirm: 'confirm',
  selection: 'selection',
})

/**
 * 取某个 prefix 下的完整路由表；UI 侧按同样的规则拼路径。
 * @param {string} prefix 例如 `/agentic`
 * @returns {Record<keyof typeof ROUTE_PATHS, string> & { taskDetail: (taskId: string) => string }}
 */
export function routesOf(prefix) {
  const base = prefix.replace(/\/+$/, '')
  return {
    status: `${base}/${ROUTE_PATHS.status}`,
    surfaces: `${base}/${ROUTE_PATHS.surfaces}`,
    tasks: `${base}/${ROUTE_PATHS.tasks}`,
    taskDetail: (taskId) => `${base}/${ROUTE_PATHS.tasks}/${encodeURIComponent(taskId)}`,
    select: `${base}/${ROUTE_PATHS.select}`,
    bind: `${base}/${ROUTE_PATHS.bind}`,
    bindings: `${base}/${ROUTE_PATHS.bindings}`,
    events: `${base}/${ROUTE_PATHS.events}`,
    navigateAck: `${base}/${ROUTE_PATHS.navigateAck}`,
    proposalsSettle: `${base}/${ROUTE_PATHS.proposalsSettle}`,
    confirm: `${base}/${ROUTE_PATHS.confirm}`,
    selection: `${base}/${ROUTE_PATHS.selection}`,
  }
}

/** 已实现的事件种类（SSE 推给 UI 的 `kind`）。 */
export const EVENTS = Object.freeze({
  /** 会话 → UI：按登记打开一面；带 commandId，UI 应用后回报 navigate/ack。 */
  navigate: 'navigate',
  /** 会话 → UI：把草稿推给界面本地状态；零业务写，采用与否由人点。 */
  proposal: 'proposal',
  /** UI → 会话：提案被采用或忽略（只记账，不写业务）。 */
  proposalSettled: 'proposal-settled',
  /** 事实被改写：UI 据此刷新清单与详情，而不是看模型说了什么。 */
  taskChanged: 'task-changed',
  /** UI → 会话：人在界面上「添加到对话」的选中项变了；随下一条 prompt 带入一次即消费，零业务写。 */
  selection: 'selection-changed',
})

/** 已实现的事件种类清单（测试据此断言保留能力尚未出现）。 */
export const IMPLEMENTED_EVENT_KINDS = Object.freeze(Object.values(EVENTS))

/** 导航回执的合法状态：已应用 / 目标已不活动 / 该面此刻不可用 / 与本地状态冲突。 */
export const NAVIGATION_STATUS = Object.freeze(['applied', 'inactive', 'unavailable', 'conflict'])

/**
 * 保留能力：契约里定形状，本期不实现。
 *
 * 之所以先定形状：三样都是协议层的（业务回执、表单实例与草稿版本、落锤幂等）。
 * 等到实现时才补，会逼着已经落地的登记与线形状再改一轮。
 * 未实现之前，测试断言它们**不出现**在事件与响应里 —— 设计里写过的契约不等于代码里存在。
 */
export const RESERVED = Object.freeze({
  /** 业务写入结果以持久记录投影回发起会话。 */
  receipt: 'receipt',
  /** 表单实例标识与草稿版本；UI 回报实际版本，冲突即 conflict。 */
  formInstance: 'formInstance',
  /** 落锤请求的幂等键：崩溃窗口与重放的恢复依据。 */
  idempotencyKey: 'idempotencyKey',
})

/**
 * 这个事件种类是不是保留能力。
 * @param {string} kind
 * @returns {boolean}
 */
export function isReservedKind(kind) {
  return /** @type {string[]} */ (Object.values(RESERVED)).includes(kind)
}

/**
 * 框架自己的错误：带 HTTP 状态与稳定 code。
 *
 * code 参与判断，message 是给人看的中文说明。领域后端的拒绝由领域适配器翻译成这个形状，
 * 框架不替业务编造原因。
 */
export class AgenticError extends Error {
  /**
   * @param {number} status HTTP 状态码
   * @param {string} code 稳定错误码（见 CODES）
   * @param {string} message 说明
   * @param {unknown} [data] 附加上下文（绝不放凭据）
   */
  constructor(status, code, message, data) {
    super(message)
    this.name = 'AgenticError'
    this.status = status
    this.code = code
    this.data = data ?? null
  }
}

/** 框架用到的稳定错误码。领域可以有自己的一份，但不得与这些重名。 */
export const CODES = Object.freeze({
  /** 协议版本不匹配 */
  protocolMismatch: 'protocol-mismatch',
  /** 登记里没有这个面 */
  unknownSurface: 'unknown-surface',
  /** 这个面不适用于当前对象类型或任务类型 */
  surfaceNotApplicable: 'surface-not-applicable',
  /** 这个面不收草稿，只能打开 */
  noDraft: 'no-draft',
  /** 这个面没有声明可选中对象，不能「添加到对话」 */
  noSelection: 'no-selection',
  /** 选中项形状不合法或超过面声明的上限 */
  badSelection: 'bad-selection',
  /** 草稿形状不合法 */
  badDraft: 'bad-draft',
  /** 草稿清洗后为空 */
  emptyProposal: 'empty-proposal',
  /** 整单材料缺必填或格式不合法 */
  badMaterial: 'bad-material',
  /** 这条会话没有绑定任务 */
  sessionNotBound: 'session-not-bound',
  /** 请求的任务不是这条会话绑定的任务 */
  taskNotBound: 'task-not-bound',
  /** 服务端此刻没有给这个动作 */
  actionNotOffered: 'action-not-offered',
  /** 任务此刻办不了 */
  taskBlocked: 'task-blocked',
  /** 任务没有可办理的对象 */
  noTarget: 'no-target',
  /** 确认句柄无效、过期、已被使用或与本次动作对不上 */
  confirmationInvalid: 'confirmation-invalid',
  /** 没有启用确认凭据仓 */
  confirmationUnavailable: 'confirmation-unavailable',
  /** 缺会话身份 */
  noSession: 'no-session',
  /** 缺导航 commandId */
  badCommandId: 'bad-command-id',
  /** 请求体或参数不合法 */
  badRequest: 'bad-request',
  /** 未知路径 */
  unknownRoute: 'unknown-route',
  /** 资源不存在或不属于本人（由后端裁决） */
  notFound: 'not-found',
  /** 方法不允许 */
  methodNotAllowed: 'method-not-allowed',
  /** 宿主存储不可用 */
  storageUnavailable: 'storage-unavailable',
  /** host 尚未就绪 */
  notReady: 'not-ready',
  /** 工作区未配置 */
  workspaceNotConfigured: 'workspace-not-configured',
  /** 领域后端拒绝了这次请求 */
  domainRejected: 'domain-rejected',
  /** 领域后端不可达或返回了看不懂的东西 */
  domainError: 'domain-error',
  /** 面插件或插件组合的形状不合法（装配期） */
  badPlugin: 'bad-plugin',
})

/**
 * 稳定标识：给 proposalId、commandId 与日志用，不参与业务判断。
 * @param {string} prefix
 * @returns {string}
 */
export function correlationId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

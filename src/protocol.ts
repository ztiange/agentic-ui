/** v4 只处理会话与工作区，待办导航由宿主按需挂载。 */
export const PROTOCOL_VERSION = 4
/** 可选表单协作能力，不改变 v4 基础协议与旧路由语义。 */
export const FORM_EDITING_CAPABILITY = 1

export const ROUTE_PATHS = Object.freeze({
  status: 'status', surfaces: 'surfaces', events: 'events', navigateAck: 'navigate/ack',
  selection: 'selection', workspace: 'workspace', edit: 'edit', proposalsSettle: 'proposals/settle',
  submit: 'submit', confirm: 'confirm', back: 'back', discard: 'discard',
})

/** 表单协作的独立路由，与 v4 路由表分开协商。 */
export const FORM_ROUTE_PATHS = Object.freeze({
  bind: 'forms/bind',
  unbind: 'forms/unbind',
  capture: 'forms/capture',
  reference: 'forms/reference',
  response: 'forms/response',
  apply: 'forms/apply',
  dismiss: 'forms/dismiss',
})

export function routesOf(prefix: string) {
  return Object.fromEntries(Object.entries(ROUTE_PATHS).map(([key,path]) =>
    [key, prefix.replace(/\/+$/, '') + '/' + path])) as Record<keyof typeof ROUTE_PATHS, string>
}

export const EVENTS = Object.freeze({
  navigate: 'navigate', selection: 'selection-changed', proposal: 'proposal',
  proposalSettled: 'proposal-settled', changed: 'workspace-changed',
  committed: 'committed', focus: 'session-focus',
})
export const IMPLEMENTED_EVENT_KINDS = Object.freeze(Object.values(EVENTS))
export const NAVIGATION_STATUS = Object.freeze(['applied', 'inactive', 'unavailable', 'conflict'])

/**
 * 框架自己的错误：带 HTTP 状态与稳定 code。
 *
 * code 参与判断，message 是给人看的中文说明。领域后端的拒绝由领域适配器翻译成这个形状，
 * 框架不替业务编造原因。
 */
export class AgenticError extends Error {
  /** HTTP 状态码 */
  status: number
  /** 稳定错误码（见 CODES） */
  code: string
  /** 附加上下文（绝不放凭据） */
  data: unknown

  constructor(status: number, code: string, message: string, data?: unknown) {
    super(message)
    this.name = 'AgenticError'
    this.status = status
    this.code = code
    this.data = data ?? null
  }
}

/** 框架用到的稳定错误码。领域可以有自己的一份，但不得与这些重名。 */
export const CODES = Object.freeze({
  staleWorkspace: 'stale-workspace',
  sessionForbidden: 'session-forbidden',
  navigationConflict: 'navigation-conflict',
  /** 协议版本不匹配 */
  protocolMismatch: 'protocol-mismatch',
  unknownTool: 'unknown-tool',
  /** 登记里没有这个面 */
  unknownSurface: 'unknown-surface',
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
  /** 服务端此刻没有给这个动作 */
  actionNotOffered: 'action-not-offered',
  /** 任务此刻办不了 */
  taskBlocked: 'task-blocked',
  /** 确认句柄无效、过期、已被使用或与本次动作对不上 */
  confirmationInvalid: 'confirmation-invalid',
  /** 确认凭据缺失或无效 */
  confirmationUnavailable: 'confirmation-unavailable',
  /** 缺会话身份 */
  noSession: 'no-session',
  /** 缺导航 commandId */
  badCommandId: 'bad-command-id',
  /** 请求体或参数不合法 */
  badRequest: 'bad-request',
  /** 未知路径 */
  unknownRoute: 'unknown-route',
  /** 方法不允许 */
  methodNotAllowed: 'method-not-allowed',
  /** 宿主存储不可用 */
  storageUnavailable: 'storage-unavailable',
  /** host 尚未就绪 */
  notReady: 'not-ready',
  /** 领域后端不可达或返回了看不懂的东西 */
  domainError: 'domain-error',
  /** 应用或能力定义的形状不合法（装配期） */
  badPlugin: 'bad-plugin',
  /** 表单未绑定、页面已断开或跨端响应超时 */
  formUnavailable: 'form-unavailable',
  /** 表单适配器拒绝本次读取、校验或写入 */
  formRejected: 'form-rejected',
  /** 当前表单内容与用户核对的值不一致 */
  formConflict: 'form-conflict',
})

/**
 * 稳定标识：给 proposalId、commandId 与日志用，不参与业务判断。
 */
export function correlationId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

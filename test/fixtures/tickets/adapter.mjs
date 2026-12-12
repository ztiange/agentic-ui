// @ts-check
/**
 * 样例域「工单」的领域适配器：把一个内存里的工单后端接到框架上。
 *
 * 它按契约实现 `DomainAdapter` 的每个端口，并且刻意让几处**不是**框架替它做的：
 *
 * - 任务 id 是 `triage:T-1001`，与办理对象 `ticket T-1001` 不同 —— 框架不假设两者相等；
 * - 落锤材料用登记里的同一份字段声明按 `whole` 语义校验（草稿按 `partial`）：声明只写一次；
 * - 确认两段式在领域内实现：首次调用回摘要 + 后端凭据，框架摘掉凭据换成一次性句柄；
 * - 「转派必须给工号」是跨字段规则，框架不懂，只由领域在两处各判一次（草稿期与落锤期）。
 *
 * 后端是内存桩，没有任何网络；真实域把这里换成 HTTP 调用即可，形状不变。
 */
import { randomBytes } from 'node:crypto'
import { AgenticError, CODES, cleanDraft } from '../../../src/index.mjs'
import { LABEL_FIELDS, TICKET_OBJECT_TYPE, TICKET_TASK_TYPE, TRIAGE_FIELDS } from './registry.mjs'

/** 领域命名空间：绑定键与工具前缀都从它来。 */
export const NAMESPACE = 'hello'
const TASK_PREFIX = 'triage:'
const CREDENTIAL_TTL_MS = 60_000

/**
 * 工单号 → 任务 id。
 * @param {string} ticketId
 * @returns {string}
 */
export function taskIdOf(ticketId) {
  return `${TASK_PREFIX}${ticketId}`
}

/**
 * @returns {Array<{ id: string, title: string, status: string, priority: string, labels: string[], assignee: string|null, watchers: { employeeId: string, notify?: boolean }[], createdAt: string, version: number, triage: Record<string, unknown>|null }>}
 */
function seed() {
  return [
    {
      id: 'T-1001',
      title: '发票抬头填错',
      status: 'open',
      priority: 'normal',
      labels: ['发票'],
      assignee: null,
      watchers: [],
      createdAt: '2026-12-10T09:00:00.000Z',
      version: 1,
      triage: null,
    },
    {
      id: 'T-1002',
      title: '差旅补贴标准咨询',
      status: 'open',
      priority: 'low',
      labels: [],
      assignee: null,
      watchers: [],
      createdAt: '2026-12-11T10:30:00.000Z',
      version: 1,
      triage: null,
    },
  ]
}

/** 不变量检查要用的合法样例取值（契约检查需要一份真的提案与落锤输入）。 */
export const SAMPLE = Object.freeze({
  taskId: taskIdOf('T-1001'),
  otherTaskId: taskIdOf('T-1002'),
  proposal: { surfaceId: 'ticket.triage', draft: { action: 'accept', note: '发票抬头需重开' } },
  confirm: { action: 'triage', otherAction: 'label', input: { action: 'accept', note: '发票抬头需重开' } },
})

/**
 * @typedef {object} HelloDomainOptions
 * @property {string} [accountId] 当前身份，默认 `E1001`
 * @property {string} [displayName]
 * @property {() => number} [now]
 */

/**
 * @param {HelloDomainOptions} [options]
 */
export function createHelloDomain(options = {}) {
  const accountId = options.accountId ?? 'E1001'
  const displayName = options.displayName ?? '张三'
  const now = options.now ?? (() => Date.now())
  const tickets = seed()
  /** 后端确认凭据 → 待执行的动作与材料（框架永远看不到这张表的内容）。 */
  /** @type {Map<string, { key: string, material: Record<string, unknown>, expiresAt: number }>} */
  const pending = new Map()
  const counters = { execute: 0, validateDraft: 0 }

  /**
   * @param {unknown} ticketId
   * @returns {ReturnType<typeof seed>[number]}
   */
  function requireTicket(ticketId) {
    const id = typeof ticketId === 'string' ? ticketId : ''
    const ticket = tickets.find((item) => item.id === id)
    if (ticket === undefined) throw new AgenticError(404, CODES.notFound, `没有工单 ${id || '(空)'}`)
    return ticket
  }

  /**
   * @param {unknown} taskId
   * @returns {ReturnType<typeof seed>[number]}
   */
  function requireTask(taskId) {
    const id = typeof taskId === 'string' ? taskId : ''
    if (!id.startsWith(TASK_PREFIX)) throw new AgenticError(404, CODES.notFound, `没有任务 ${id || '(空)'}`)
    return requireTicket(id.slice(TASK_PREFIX.length))
  }

  /**
   * @param {ReturnType<typeof seed>[number]} ticket
   * @returns {import('../../../src/ports.mjs').TaskRef}
   */
  function taskRefOf(ticket) {
    return {
      id: taskIdOf(ticket.id),
      type: TICKET_TASK_TYPE,
      title: `分诊 ${ticket.id} · ${ticket.title}`,
      status: ticket.status,
      since: ticket.createdAt,
      target: { type: TICKET_OBJECT_TYPE, id: ticket.id },
    }
  }

  /**
   * 可办动作由后端此刻的状态算出：模型与框架都不从状态推断动作。
   * @param {ReturnType<typeof seed>[number]} ticket
   * @returns {import('../../../src/ports.mjs').TaskDetail}
   */
  function detailOf(ticket) {
    const open = ticket.status === 'open'
    return {
      task: taskRefOf(ticket),
      target: { type: TICKET_OBJECT_TYPE, id: ticket.id },
      actions: open
        ? [
            { action: 'triage', label: '提交分诊', requiresConfirmation: true },
            { action: 'label', label: '保存标签', requiresConfirmation: true },
          ]
        : [],
      blockedReason: open ? null : `工单 ${ticket.id} 已分诊完成（${String(ticket.triage?.action ?? '未知')}）`,
      facts: {
        ticketId: ticket.id,
        title: ticket.title,
        status: ticket.status,
        priority: ticket.priority,
        labels: ticket.labels.length > 0 ? ticket.labels.join('、') : '（无）',
        assignee: ticket.assignee ?? '（未指派）',
        watchers: ticket.watchers.length,
        version: ticket.version,
      },
      asOf: new Date(now()).toISOString(),
    }
  }

  /**
   * @param {string} key
   * @param {Record<string, unknown>} material
   * @param {Record<string, unknown>} summary
   * @returns {import('../../../src/ports.mjs').ExecuteResult}
   */
  function needConfirmation(key, material, summary) {
    const credential = `cred_${randomBytes(12).toString('base64url')}`
    const expiresAt = now() + CREDENTIAL_TTL_MS
    pending.set(credential, { key, material, expiresAt })
    return {
      ok: false,
      needConfirmation: true,
      confirmation: { summary, credential, expiresAt: new Date(expiresAt).toISOString() },
    }
  }

  /**
   * 后端凭据一次有效：取出即作废，对不上也不能留着再试。
   * @param {string} credential
   * @param {string} key
   * @returns {Record<string, unknown>}
   */
  function takeCredential(credential, key) {
    const entry = pending.get(credential)
    if (entry === undefined) throw new AgenticError(409, CODES.confirmationInvalid, '确认凭据无效或已被使用')
    pending.delete(credential)
    if (entry.expiresAt <= now()) throw new AgenticError(409, CODES.confirmationInvalid, '确认凭据已过期')
    if (entry.key !== key) throw new AgenticError(409, CODES.confirmationInvalid, '确认凭据与本次动作或对象不一致')
    return entry.material
  }

  /** @type {import('../../../src/ports.mjs').DomainAdapter} */
  const adapter = {
    namespace: NAMESPACE,

    identity: async () => ({ accountId, displayName }),

    tasks: {
      list: async () => tickets.filter((ticket) => ticket.status === 'open').map(taskRefOf),
      detail: async (taskId) => detailOf(requireTask(taskId)),
    },

    fingerprintOf: (task) =>
      [task.type, task.target?.type ?? '', task.target?.id ?? '', task.status ?? '', task.since ?? ''].join('|'),

    resolveTarget: async (ctx) => {
      switch (ctx.surface.id) {
        case 'ticket.triage':
        case 'ticket.labels': {
          if (ctx.binding === null) {
            throw new AgenticError(409, CODES.sessionNotBound, '样例域：任务面必须先绑定任务')
          }
          const ticket = requireTask(ctx.binding.taskId)
          return {
            kind: 'task',
            taskId: ctx.binding.taskId,
            objectType: TICKET_OBJECT_TYPE,
            objectId: ticket.id,
            view: ctx.surface.id === 'ticket.triage' ? 'triage' : 'labels',
          }
        }
        case 'ticket.board':
          return { kind: 'page', view: 'board', params: ctx.params }
        case 'ticket.detail': {
          const ticket = requireTicket(ctx.params.ticketId)
          return { kind: 'object', objectType: TICKET_OBJECT_TYPE, objectId: ticket.id, view: 'detail' }
        }
        default:
          throw new AgenticError(500, CODES.domainError, `样例域没有为 ${ctx.surface.id} 解析导航目标`)
      }
    },

    validateDraft: async (ctx) => {
      counters.validateDraft += 1
      const draft = { ...ctx.draft }
      // 跨字段规则：框架不懂，只由领域判
      if (ctx.surface.id === 'ticket.triage' && draft.action === 'reassign' && draft.assignee === undefined) {
        throw new AgenticError(400, CODES.badDraft, '转派必须给出受理人工号')
      }
      // 领域可以改已声明字段的值（框架会再过一遍白名单，不许借校验发明字段）
      if (Array.isArray(draft.labels)) {
        draft.labels = [...new Set(draft.labels.map((label) => String(label).toLowerCase()))]
      }
      return draft
    },

    execute: async (ctx) => {
      counters.execute += 1
      const key = `${ctx.action}\u0000${ctx.target.type}\u0000${ctx.target.id}`
      const ticket = requireTicket(ctx.target.id)

      if (ctx.action === 'triage') {
        const material = cleanDraft(TRIAGE_FIELDS, ctx.input, 'whole')
        if (material.action === 'reassign' && material.assignee === undefined) {
          throw new AgenticError(400, CODES.badMaterial, '转派必须给出受理人工号')
        }
        if (ctx.credential === undefined) {
          return needConfirmation(key, material, {
            动作: '提交分诊',
            工单: ticket.id,
            标题: ticket.title,
            分诊结论: material.action,
            说明: material.note ?? '（未填）',
            转派给: material.assignee ?? '（不转派）',
          })
        }
        const approved = takeCredential(ctx.credential, key)
        ticket.status = 'triaged'
        ticket.triage = { ...approved, at: new Date(now()).toISOString() }
        if (typeof approved.assignee === 'string') ticket.assignee = approved.assignee
        ticket.version += 1
        return {
          ok: true,
          data: { ticketId: ticket.id, status: ticket.status, version: ticket.version, assignee: ticket.assignee },
        }
      }

      if (ctx.action === 'label') {
        const material = cleanDraft(LABEL_FIELDS, ctx.input, 'whole')
        if (Object.keys(material).length === 0) {
          throw new AgenticError(400, CODES.badMaterial, '标签材料至少要给一项')
        }
        if (ctx.credential === undefined) {
          return needConfirmation(key, material, {
            动作: '保存标签',
            工单: ticket.id,
            标签: Array.isArray(material.labels) ? material.labels.join('、') : '（不改）',
            优先级: material.priority ?? '（不改）',
            关注人: Array.isArray(material.watchers) ? material.watchers.length : 0,
          })
        }
        const approved = takeCredential(ctx.credential, key)
        if (Array.isArray(approved.labels)) ticket.labels = approved.labels.map((label) => String(label))
        if (typeof approved.priority === 'string') ticket.priority = approved.priority
        if (Array.isArray(approved.watchers)) {
          ticket.watchers = approved.watchers.map((watcher) => ({
            employeeId: String(/** @type {any} */ (watcher).employeeId),
            notify: /** @type {any} */ (watcher).notify === true,
          }))
        }
        ticket.version += 1
        return {
          ok: true,
          data: { ticketId: ticket.id, labels: ticket.labels, priority: ticket.priority, version: ticket.version },
        }
      }

      throw new AgenticError(409, CODES.actionNotOffered, `样例域不认识动作 ${ctx.action}`)
    },

    readTools: [
      {
        name: 'hello_ticket_facts',
        description: '读一条工单的事实（只读，不改任何东西）。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ticketId: { type: 'string', description: '工单号（如 T-1001）', pattern: '^T-\\d+$' },
          },
          required: ['ticketId'],
        },
        execute: async (args) => {
          const ticket = requireTicket(args.ticketId)
          return {
            ticketId: ticket.id,
            title: ticket.title,
            status: ticket.status,
            priority: ticket.priority,
            labels: ticket.labels,
            assignee: ticket.assignee,
            watchers: ticket.watchers.length,
            version: ticket.version,
            asOf: new Date(now()).toISOString(),
          }
        },
      },
    ],
  }

  return {
    adapter,
    accountId,
    sample: SAMPLE,
    /** 后端事实（测试断言「零业务写」时直接看这里）。 */
    backend: { tickets, pending },
    /** 领域调用计数：不变量检查用它证明打开与推草稿没有落锤。 */
    calls: {
      execute: () => counters.execute,
      validateDraft: () => counters.validateDraft,
    },
  }
}

/** 只有工作流的确认入口能调用领域执行器。浏览器只能持有一次性句柄。 */
import { randomBytes } from 'node:crypto'
import { AgenticError, CODES, EVENTS } from '../protocol.ts'
import type { BindingRecord, Confirmation, DomainAdapter, TaskDetail } from '../ports.ts'
import type { SessionRuntime } from '../runtime.ts'

const HANDLE_TTL_MS = 120_000

interface Target {
  accountId: string
  taskId: string
  sessionId: string
  action: string
  objectType: string
  objectId: string
}

interface ConfirmRequest {
  sessionId: string
  taskId: string
  action: string
  input?: Record<string, unknown>
  confirmationId?: unknown
}

export function createConfirmations({
  runtime, now, bindingFor, detailOf, sessionAllowed, execute, contexts,
}: {
  runtime: Pick<SessionRuntime, 'identityOf' | 'requireSession' | 'forbidden' | 'authorizedSession' | 'publish'>
  now: () => number
  bindingFor: (sessionId: string, accountId: string) => BindingRecord | undefined
  detailOf: (taskId: string) => Promise<TaskDetail>
  sessionAllowed: (sessionId: string) => boolean
  execute: DomainAdapter['execute']
  contexts: Map<string, TaskDetail>
}) {
  const { identityOf, requireSession, forbidden, authorizedSession, publish } = runtime
  const confirmations = new Map<string, Target & { credential: string, expiresAt: number }>()

  function prune() {
    const time = now()
    for (const [key, entry] of confirmations) {
      if (entry.expiresAt <= time) confirmations.delete(key)
    }
  }

  function stashConfirmation(confirmation: Confirmation, target: Target) {
    const credential = confirmation?.credential
    if (typeof credential !== 'string' || !credential.trim()) {
      throw new AgenticError(502, CODES.confirmationUnavailable, '领域未返回有效的确认凭据')
    }
    prune()
    const current = now()
    const limit = current + HANDLE_TTL_MS
    const stated = confirmation.expiresAt === undefined ? limit : Date.parse(confirmation.expiresAt)
    if (!Number.isFinite(stated) || stated <= current) {
      throw new AgenticError(502, CODES.confirmationUnavailable, '领域返回的确认凭据已过期或有效期无效')
    }
    const expiry = Math.min(stated, limit)
    const handle = 'cfh_' + randomBytes(12).toString('base64url')
    confirmations.set(handle, { credential, ...target, expiresAt: expiry })
    return { summary: confirmation.summary, confirmationId: handle, expiresAt: new Date(expiry).toISOString() }
  }

  /**
   * 把浏览器带来的句柄换成真凭据。句柄一次有效：取出即作废，对不上也不能留着再试。
   */
  function takeCredential(handle: unknown, expect: Target): string|undefined {
    if (handle === undefined || handle === null || handle === '') return undefined
    if (typeof handle !== 'string') throw new AgenticError(409, CODES.confirmationInvalid, '确认句柄无效')
    const id = handle.trim()
    const entry = confirmations.get(id)
    if (entry === undefined) {
      throw new AgenticError(409, CODES.confirmationInvalid, '确认已失效或已被使用，请重新发起确认')
    }
    confirmations.delete(id)
    if (entry.expiresAt <= now()) {
      throw new AgenticError(409, CODES.confirmationInvalid, '确认已过期，请重新发起确认')
    }
    if (entry.accountId !== expect.accountId || entry.taskId !== expect.taskId ||
        entry.sessionId !== expect.sessionId || entry.action !== expect.action ||
        entry.objectType !== expect.objectType || entry.objectId !== expect.objectId) {
      throw new AgenticError(409, CODES.confirmationInvalid, '确认句柄与本次动作或对象不一致，请重新发起确认')
    }
    return entry.credential
  }

  async function confirm(request: ConfirmRequest, req?: unknown) {
    const id = requireSession(request.sessionId)
    if (!sessionAllowed(id)) forbidden()
    const taskId = typeof request.taskId === 'string' ? request.taskId.trim() : ''
    const action = typeof request.action === 'string' ? request.action.trim() : ''
    if (taskId === '' || action === '') {
      throw new AgenticError(400, CODES.badRequest, '落锤需要 taskId 与 action')
    }
    const identity = await identityOf()
    const binding = bindingFor(id, identity.accountId)
    if (binding === undefined) {
      throw new AgenticError(409, CODES.sessionNotBound, '这条会话没有绑定任务：先选中任务，再落锤')
    }
    if (binding.taskId !== taskId) {
      throw new AgenticError(409, CODES.taskNotBound, `这条会话绑定的是任务 ${binding.taskId}，不能在任务 ${taskId} 上落锤`)
    }
    const detail = await detailOf(taskId)
    if (detail.blockedReason !== null && detail.blockedReason !== '') {
      throw new AgenticError(409, CODES.taskBlocked, detail.blockedReason)
    }
    const offered = detail.actions.find((item) => item.action === action)
    if (offered === undefined) {
      throw new AgenticError(409, CODES.actionNotOffered, `服务端此刻没有给这条任务「${action}」这个动作：可能已被办理或状态已变`)
    }
    if (detail.target === null) {
      throw new AgenticError(409, CODES.noTarget, '这条任务没有可办理的业务对象')
    }
    // 上面的异步读取可能跨过一次撤权。提交前再次核对宿主权限。
    if (!sessionAllowed(id)) forbidden()
    if (req !== undefined) authorizedSession(req, id, identity.accountId)
    const target = {
      accountId: identity.accountId, taskId, sessionId: id, action,
      objectType: detail.target.type, objectId: detail.target.id,
    }
    const credential = takeCredential(request.confirmationId, target)
    const result = await execute({
      sessionId: id,
      action,
      target: detail.target,
      input: request.input ?? {},
      credential,
      offered,
      idempotencyKey: undefined,
    })
    if (result.ok === false) {
      return {
        ok: true,
        needConfirmation: true,
        confirmation: stashConfirmation(result.confirmation, target),
      }
    }
    publish({
      kind: EVENTS.taskChanged,
      sessionId: id,
      taskId,
      action,
      objectType: detail.target.type,
      objectId: detail.target.id,
    })
    // 落锤后快照已过期：重读一次，失败不影响这次落锤的结果
    try {
      contexts.set(id, await detailOf(taskId))
    } catch {
      contexts.delete(id)
    }
    return { ok: true, action, target: detail.target, data: result.data }
  }

  return {
    confirm,
    count() {
      prune()
      return confirmations.size
    },
    clear: () => confirmations.clear(),
  }
}

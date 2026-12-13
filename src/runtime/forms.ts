import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { AgenticError, CODES } from '../protocol.ts'
import { cleanDraft } from '../draft.ts'
import { requireText } from '../http.ts'
import type { ActionOffer, Binding, Fields, Form, Tool } from '../application.ts'
import type { SessionPolicy } from '../ports.ts'

export interface Page {
  tool: Tool
  args: Fields
  entryRef?: string
  data: Fields
  binding?: Binding
}
export type Snapshot = { generation: number, draftVersion: number }
export type Submit = Snapshot & { actionId: string, submissionId: string, fields: Fields }
export type SubmissionResult =
  | { state: 'committed', data: Fields }
  | { state: 'pending', summary: string, confirmationId: string, expiresAt: number }
  | { state: 'conflict' | 'rejected', reason: string }

export function stale(message = '表单已经变化，请刷新后再操作'): never {
  throw new AgenticError(409, CODES.staleWorkspace, message)
}
export function checkStamp(current: Snapshot, stamp: Snapshot) {
  if (current.generation !== stamp.generation || current.draftVersion !== stamp.draftVersion) stale()
}

export function available(page: Page, policy: SessionPolicy): ActionOffer[] {
  const form = page.tool.surface
  if (form?.kind !== 'form' || !page.binding) return []
  const names = new Set(form.fields.fields.map(f => f.name))
  return page.binding.offers.flatMap(offer => {
    if (!form.actions.some(a => a.id === offer.actionId) ||
        (policy.actions && !policy.actions.includes(offer.actionId))) return []
    return [{ actionId: offer.actionId, writable: offer.writable.filter(key => names.has(key)),
      requiresConfirmation: offer.requiresConfirmation === true }]
  })
}

function clean(form: Form, raw: Fields, writable: readonly string[], suggestion: boolean) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AgenticError(400, CODES.badDraft, '表单字段必须为对象')
  }
  const fields = form.fields.fields.filter(f => writable.includes(f.name) &&
    (!suggestion || form.agentFields.includes(f.name)))
  if (Object.keys(raw).some(key => !fields.some(f => f.name === key))) {
    throw new AgenticError(403, CODES.badMaterial, '包含当前不可写的字段')
  }
  return cleanDraft(fields.map(f => ({ ...f, required: false })), raw, suggestion ? 'partial' : 'whole')
}

export function writable(form: Form, offers: ActionOffer[]) {
  return form.actions.length ? [...new Set(offers.flatMap(a => a.writable))] : form.fields.fields.map(f => f.name)
}

export function checkDraft(form: Form, fields: Fields, offers: ActionOffer[], suggestion = false) {
  const draft = clean(form, fields, writable(form, offers), suggestion)
  if (suggestion && !Object.keys(draft).length) throw new AgenticError(400, CODES.emptyProposal, '没有可采用的字段')
  return draft
}

export type Pending = {
  id: string
  request: Submit
  summary: string
  input: Fields
  credential: string
  expiresAt: number
  binding: Binding
}

/** 凭据和原材料只保存在所属会话内。确认请求只接收一次性句柄。 */
export async function executeForm(
  page: Page, policy: SessionPolicy, actorId: string, request: Submit,
  now: () => number, pending?: Pending,
): Promise<{ result: SubmissionResult, pending?: Pending }> {
  const form = page.tool.surface
  const binding = page.binding
  if (form?.kind !== 'form' || !binding) stale()
  const action = form.actions.find(a => a.id === request.actionId)
  const offer = available(page, policy).find(a => a.actionId === request.actionId)
  if (!offer || !action) throw new AgenticError(403, CODES.actionNotOffered, '表单未授权此操作')
  requireText(request.submissionId, 'submissionId')
  const material = clean(form, request.fields, offer.writable, false)
  const executor = action.executor
  let input: Fields
  try {
    input = executor.input.parse(action.inputFrom(material))
  } catch (error) {
    throw new AgenticError(400, CODES.badMaterial, error instanceof Error ? error.message : '动作材料无效')
  }
  if (pending && (pending.expiresAt <= now() || !isDeepStrictEqual(pending.binding, binding) ||
      !isDeepStrictEqual(pending.input, input))) stale('确认已失效')
  const output = await executor.execute(input, {
    actorId, targetRef: binding.targetRef, expectedRevision: binding.revision,
    actionId: action.id, submissionId: request.submissionId, credential: pending?.credential,
  })
  if (output.state === 'pending') {
    const expiresAt = Math.min(now() + 120_000, output.expiresAt ?? Infinity)
    if (!output.summary?.trim() || !output.credential?.trim() || !Number.isFinite(expiresAt) || expiresAt <= now() || pending) {
      throw new AgenticError(502, CODES.confirmationUnavailable, '无法取得有效确认凭据')
    }
    const id = randomUUID()
    return {
      pending: { id, summary: output.summary, request: structuredClone(request), input, binding, credential: output.credential, expiresAt },
      result: { state: 'pending', summary: output.summary, confirmationId: id, expiresAt },
    }
  }
  if (output.state === 'committed') return { result: { state: 'committed', data: executor.output.parse(output.data) } }
  if (!['conflict', 'rejected'].includes(output.state) || !output.reason?.trim()) {
    throw new AgenticError(502, CODES.domainError, '业务端没有返回有效的执行结果')
  }
  return { result: { state: output.state, reason: output.reason } }
}

/** 提案只能把材料送到界面。这个模块没有执行器，采用与丢弃都只发布事件。 */
import { AgenticError, CODES, EVENTS, correlationId } from '../protocol.ts'
import { cleanDraft } from '../draft.ts'
import { surfaceOf } from '../registry.ts'
import type { DomainAdapter } from '../ports.ts'
import type { SessionRuntime, Workflow } from '../runtime.ts'

export function createProposals({ runtime, contextOf, validateDraft }: {
  runtime: Pick<SessionRuntime, 'ui' | 'requireSession' | 'requireSurfaceAccess' | 'identityOf' | 'cleanSurfaceParams' | 'publish'>
  contextOf: Workflow['contextOf']
  validateDraft: DomainAdapter['validateDraft']
}) {
  const { ui: { surfaces }, requireSession, requireSurfaceAccess, cleanSurfaceParams, identityOf, publish } = runtime
  const proposals = new Map<string, { proposalId: string, surface: string }>()

  /**
   * 助手把已知内容作为草稿推给界面。**零业务写**：草稿只进界面本地状态，落锤永远由人按。
   */
  async function proposeSurface(sessionId: string, request: { surface?: string, params?: Record<string, unknown>, draft?: unknown } = {}) {
    const id = requireSession(sessionId)
    const surface = surfaceOf(surfaces, request.surface)
    requireSurfaceAccess(id, surface)
    if (surface.draft === null) {
      throw new AgenticError(400, CODES.noDraft, `「${surface.title}」不收草稿：只能打开`)
    }
    const params = cleanSurfaceParams(surface, request.params)
    const raw = request.draft
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AgenticError(400, CODES.badDraft, '草稿必须是一个对象')
    }
    let payload = cleanDraft(surface.draft.fields, raw, 'partial', { required: surface.draft.required ?? [] })
    if (Object.keys(payload).length === 0) {
      throw new AgenticError(400, CODES.emptyProposal, `「${surface.title}」的草稿清洗后没有可用字段`)
    }
    const identity = await identityOf()
    const { binding, detail } = await contextOf(id, identity.accountId, surface)
    if (validateDraft !== undefined) {
      const validated = await validateDraft({ sessionId: id, surface, params, draft: payload, binding, detail })
      if (validated === null || typeof validated !== 'object' || Array.isArray(validated)) {
        throw new AgenticError(500, CODES.domainError, '领域校验草稿后没有返回对象')
      }
      // 领域只能改已声明字段的值，不能借校验替某个类型发明字段：再过一遍白名单
      payload = cleanDraft(surface.draft.fields, validated, 'partial', { required: surface.draft.required ?? [] })
      if (Object.keys(payload).length === 0) {
        throw new AgenticError(400, CODES.emptyProposal, `「${surface.title}」校验后没有可用字段`)
      }
    }
    requireSurfaceAccess(id, surface)
    const proposalId = correlationId('proposal')
    proposals.set(id, { proposalId, surface: surface.id })
    publish({ kind: EVENTS.proposal, sessionId: id, surface: surface.id, proposalId, payload })
    return { proposalId, surface: surface.id, payload }
  }

  /**
   * 人采用 / 丢弃提案：只记账，不写业务。
   */
  function settleProposal(sessionId: string, proposalId: string, outcome: 'accepted' | 'dismissed') {
    if (outcome !== 'accepted' && outcome !== 'dismissed') {
      throw new AgenticError(400, CODES.badRequest, '提案结局必须为 accepted 或 dismissed')
    }
    const id = requireSession(sessionId)
    const current = proposals.get(id)
    if (!current || current.proposalId !== proposalId) throw new AgenticError(409, CODES.badRequest, '该会话没有这份待处理的提案')
    requireSurfaceAccess(id, surfaceOf(surfaces, current.surface))
    proposals.delete(id)
    publish({ kind: EVENTS.proposalSettled, sessionId: id, proposalId, outcome })
  }

  return { proposeSurface, settleProposal, clear: () => proposals.clear() }
}

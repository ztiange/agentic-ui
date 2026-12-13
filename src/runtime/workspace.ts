import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { Fields, Tool, Form, Binding } from '../application.ts'
import type { SessionPolicy } from '../ports.ts'
import { AgenticError, CODES, EVENTS } from '../protocol.ts'
import { available, checkDraft, checkStamp, executeForm, stale, writable,
  type Page, type Pending, type Snapshot, type Submit, type SubmissionResult } from './forms.ts'
import { publicSurfaceOf } from './catalog.ts'

type Proposal = { proposalId: string, payload: Fields }
type Access = (tool: Tool) => Promise<SessionPolicy>
type Emit = (event: Fields) => void
export type SavedDraft = Snapshot & { toolId: string, args: Fields, entryRef?: string, targetRef?: string, revision?: string, draft: Fields }
export type ToolResult =
  | { state: 'answered', data: Fields }
  | { state: 'dispatched', data: Fields, commandId: string, surface: string }
  | { state: 'proposed', data: Fields, proposalId: string, surface: string }
  | { state: 'rejected', reason: string, code: string }

function validBinding(binding: Binding) {
  if (!binding.targetRef?.trim() || !binding.revision?.trim() || !Array.isArray(binding.offers)) return false
  const ids = new Set<string>()
  for (const offer of binding.offers) {
    if (!offer.actionId?.trim() || ids.has(offer.actionId) || !Array.isArray(offer.writable) ||
        offer.writable.some((field: unknown) => typeof field !== 'string') ||
        (offer.requiresConfirmation !== undefined && typeof offer.requiresConfirmation !== 'boolean')) return false
    ids.add(offer.actionId)
  }
  return true
}

async function read(tool: Tool, args: Fields, actorId: string, access: Access, entryRef?: string): Promise<Page> {
  await access(tool)
  let input: Fields
  try {
    input = tool.resolver.input.parse(args)
  } catch (err) {
    throw new AgenticError(400, CODES.badDraft, '参数无效，' + (err instanceof Error ? err.message : String(err)))
  }
  const resolved = await tool.resolver.resolve(input, { actorId, entryRef })
  await access(tool)
  try {
    const data = tool.resolver.output.parse(resolved.data)
    if (resolved.binding && !validBinding(resolved.binding)) throw new TypeError('业务授权无效')
    return { tool, args: structuredClone(args), entryRef,
      data: tool.surface?.dataSchema.parse(data) ?? data, binding: structuredClone(resolved.binding) }
  } catch (err) {
    throw new AgenticError(502, CODES.domainError, tool.id + ' 输出无效，' + String(err))
  }
}

/** 每条会话一份主界面。绑定和确认凭据永不进入浏览器快照。调用方按会话串行调度。 */
export function createWorkspace(actorId: string, now: () => number, emit: Emit,
  navigate: (view: ReturnType<typeof presentation>, toolId: string) => string) {
  let restrictedEntry = false
  let main: Page | undefined
  let preview: Page | undefined
  let draft: Fields = {}
  let proposal: Proposal | undefined
  let pending: Pending | undefined
  let actionPolicy: readonly string[] | undefined
  let generation = 0
  let draftVersion = 0
  const receipts = new Map<string, { tool: Tool, request: Submit, result: SubmissionResult }>()

  function reset() {
    main = preview = pending = proposal = undefined
    draft = {}
    generation++
    draftVersion = 0
  }

  function presentation(page: Page, policy: SessionPolicy) {
    const surface = page.tool.surface!
    const actions = available(page, policy)
    return {
      surface: surface.id, surfaceSpec: publicSurfaceOf(surface),
      target: { kind: 'page' as const, view: surface.rendererId, params: structuredClone(page.data) },
      preview: page === preview,
      ...(surface.kind === 'form' ? { form: {
        generation, draftVersion, canDiscard: !restrictedEntry, draft: structuredClone(draft), proposal: structuredClone(proposal),
        writable: writable(surface, actions),
        actions: actions.map(a => ({ ...a, label: surface.actions.find(item => item.id === a.actionId)!.label })),
      } } : {}),
    }
  }

  function save(): SavedDraft | undefined {
    if (!main || main.tool.surface?.kind !== 'form') return
    return { toolId: main.tool.id, args: structuredClone(main.args), entryRef: main.entryRef, targetRef: main.binding?.targetRef, revision: main.binding?.revision,
      generation, draftVersion, draft: structuredClone(draft) }
  }

  function restore(page: Page, prior: SavedDraft | undefined, policy: SessionPolicy) {
    reset()
    main = page
    actionPolicy = policy.actions?.slice()
    const surface = page.tool.surface
    if (!prior || surface?.kind !== 'form') return
    generation = Math.max(generation, prior.generation + 1)
    if (prior.toolId !== page.tool.id || prior.targetRef !== page.binding?.targetRef ||
        prior.entryRef !== page.entryRef || !isDeepStrictEqual(prior.args, page.args)) return
    const keys = writable(surface, available(page, policy))
    draft = Object.fromEntries(Object.entries(prior.draft).filter(([key]) => keys.includes(key)))
    draftVersion = prior.draftVersion
  }

  async function refresh(access: Access) {
    const prior = main
    if (!prior) stale()
    try {
      const page = await read(prior.tool, prior.args, actorId, access, prior.entryRef)
      const policy = await access(page.tool)
      if (page.binding?.targetRef !== prior.binding?.targetRef) {
        reset()
        emit({ kind: EVENTS.changed })
        stale('办理对象已改变，请重新打开')
      }
      main = page
      if (!isDeepStrictEqual(prior.binding, page.binding) || !isDeepStrictEqual(actionPolicy, policy.actions)) {
        restore(page, save(), policy)
        emit({ kind: EVENTS.changed })
        stale('业务版本或权限已变，请重新核对')
      }
      return { page, policy }
    } catch (error) {
      if (main === prior) {
        reset()
        emit({ kind: EVENTS.changed })
      }
      throw error
    }
  }

  function formOf(page: Page): Form {
    if (page.tool.surface?.kind !== 'form') throw new AgenticError(400, CODES.noDraft, '当前界面不接受草稿')
    return page.tool.surface
  }
  async function propose(stamp: Snapshot, patch: Fields, access: Access) {
    checkStamp({ generation, draftVersion }, stamp)
    const { page, policy } = await refresh(access)
    const payload = checkDraft(formOf(page), patch, available(page, policy), true)
    proposal = { proposalId: randomUUID(), payload }
    emit({ kind: EVENTS.proposal, ...proposal, generation, draftVersion })
    return proposal.proposalId
  }

  async function invoke(tool: Tool, raw: Fields, access: Access, scope?: { entryRef?: string, prior?: SavedDraft }, stamp?: Snapshot): Promise<ToolResult> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AgenticError(400, CODES.badDraft, '工具参数必须为对象')
    const { draft: patch, ...args } = raw
    if (scope) restrictedEntry = !!scope.entryRef
    if (patch !== undefined && tool.surface?.kind !== 'form') throw new AgenticError(400, CODES.noDraft, '此工具不收草稿')
    if (patch !== undefined && stamp) checkStamp({ generation, draftVersion }, stamp)
    let same = main?.tool === tool && isDeepStrictEqual(args, main.args)
    if (!scope && !same && main?.tool === tool && main.entryRef) {
      // 允许显式提供与可信入口一致的对象号，但始终由业务端复核。
      const verified = await read(tool, args, actorId, access, main.entryRef)
      if (!main.binding || verified.binding?.targetRef !== main.binding.targetRef) stale('办理目标不符')
      same = true
    }
    if (restrictedEntry && !scope && tool.surface?.kind === 'form' && !same) stale('请重新进入办理入口')
    // 在已打开的表单上只建议，不重新初始化，也不允许模型替换待办绑定。
    if (!scope && patch !== undefined && main?.tool === tool && (same || !Object.keys(args).length)) {
      const proposalId = await propose({ generation, draftVersion }, patch as Fields, access)
      return { state: 'proposed', surface: tool.surface!.id, data: {}, proposalId }
    }
    if (!scope && main?.tool.surface?.kind === 'form' && tool.surface?.kind === 'form' &&
        !same && (main.entryRef || Object.keys(draft).length || pending || proposal)) stale('请先处理当前表单')
    const page = await read(tool, !scope && same ? main!.args : args, actorId, access, scope?.entryRef ?? (same ? main?.entryRef : undefined))
    const policy = await access(tool)
    const data = tool.toAgent(structuredClone(page.data))
    if (!tool.surface) return { state: 'answered', data }
    const payload = patch === undefined ? undefined : checkDraft(formOf(page), patch as Fields, available(page, policy), true)
    if (!scope && tool.surface.kind === 'view' && main?.tool.surface?.kind === 'form') {
      preview = page
    } else {
      restore(page, scope ? scope.prior : same ? save() : undefined, policy)
      if (payload) proposal = { proposalId: randomUUID(), payload }
    }
    const commandId = navigate(presentation(page, policy), tool.id)
    return { state: 'dispatched', surface: tool.surface.id, commandId, data }
  }

  async function update(stamp: Snapshot, fields: Fields, access: Access) {
    checkStamp({ generation, draftVersion }, stamp)
    const { page, policy } = await refresh(access)
    draft = checkDraft(formOf(page), fields, available(page, policy))
    draftVersion++
    proposal = pending = undefined
    emit({ kind: EVENTS.changed, generation, draftVersion })
    return { generation, draftVersion }
  }

  async function settle(proposalId: string, outcome: string, access: Access) {
    if (!proposal || proposalId !== proposal.proposalId || !['accepted','dismissed'].includes(outcome)) stale()
    const { page, policy } = await refresh(access)
    if (outcome === 'accepted') {
      draft = checkDraft(formOf(page), { ...draft, ...proposal.payload }, available(page, policy))
      draftVersion++
      pending = undefined
    }
    proposal = undefined
    emit({ kind: EVENTS.proposalSettled, proposalId, outcome })
  }

  async function submit(request: Submit, access: Access, confirmationId?: string): Promise<SubmissionResult> {
    const prior = receipts.get(request.submissionId)
    if (prior) {
      await access(prior.tool)
      if (!isDeepStrictEqual(prior.request, request)) stale('重复提交的材料不一致')
      return structuredClone(prior.result)
    }
    if (!main) stale()
    await access(main.tool)
    checkStamp({ generation, draftVersion }, request)
    const approval = pending
    pending = undefined
    if (confirmationId !== undefined && (!approval || confirmationId !== approval.id || approval.expiresAt <= now())) {
      throw new AgenticError(409, CODES.confirmationInvalid, '确认已失效')
    }
    const { page, policy } = await refresh(access)
    if (!confirmationId && approval && approval.request.submissionId === request.submissionId) {
      if (!isDeepStrictEqual(approval.request, request)) stale('重复提交的材料不一致')
      if (approval.expiresAt > now() && available(page, policy).some(a => a.actionId === request.actionId)) {
        pending = approval
        return { state: 'pending', summary: approval.summary, confirmationId: approval.id, expiresAt: approval.expiresAt }
      }
    }
    const next = await executeForm(page, policy, actorId, request, now, confirmationId ? approval : undefined)
    pending = next.pending
    if (next.result.state === 'committed') {
      receipts.set(request.submissionId, { tool: page.tool, request: structuredClone(request), result: structuredClone(next.result) })
      if (receipts.size > 100) receipts.delete(receipts.keys().next().value!)
      reset()
      try {
        main = await read(page.tool, page.args, actorId, access, page.entryRef)
        actionPolicy = policy.actions?.slice()
        if (main.binding?.targetRef !== page.binding?.targetRef) reset()
      } catch { /* 提交已完成，刷新失败时保留回执并清空旧权限。 */ }
      emit({ kind: EVENTS.committed, submissionId: request.submissionId, actionId: request.actionId })
    }
    return next.result
  }

  return {
    save, reset, invoke, propose, update, settle, submit,
    restrictEntry() { restrictedEntry = true },
    get stamp() { return { generation, draftVersion } },
    get toolId() { return main?.tool.id },
    async confirm(id: string, access: Access) {
      if (!pending || !id || pending.id !== id) throw new AgenticError(409, CODES.confirmationInvalid, '确认已失效')
      return submit(pending.request, access, id)
    },
    async current(access: Access) {
      if (!preview && main?.tool.surface?.kind === 'form') {
        try { await refresh(access) } catch (err) {
          if (!(err instanceof AgenticError && err.code === CODES.staleWorkspace && main)) throw err
        }
      }
      const page = preview ?? main
      if (!page) return null
      const policy = await access(page.tool)
      return presentation(page, policy)
    },
    async back(access: Access) {
      if (!main || !preview) stale()
      const { policy } = await refresh(access)
      preview = undefined
      navigate(presentation(main, policy), main.tool.id)
    },
    discard(stamp: Snapshot) {
      checkStamp({ generation, draftVersion }, stamp)
      if (main?.entryRef) stale('主题表单请通过对应入口切换')
      reset()
      emit({ kind: EVENTS.changed })
    },
  }
}
export type WorkspaceState = ReturnType<typeof createWorkspace>

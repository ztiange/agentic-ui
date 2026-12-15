import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import {
  isOpenUIConversation, rendererOf,
  type Fields, type Tool, type Form, type Binding, type Surface,
} from '../application.ts'
import type { SessionPolicy } from '../ports.ts'
import { AgenticError, CODES, EVENTS } from '../protocol.ts'
import { available, checkDraft, checkStamp, executeForm, stale, writable,
  type Page, type Pending, type Snapshot, type Submit, type SubmissionResult } from './forms.ts'
import { publicSurfaceOf } from './catalog.ts'
import { descriptorFor, escapePointerSegment, parsePointer, pathIsCovered, pointerStartsWith } from '../form/core.ts'
import type {
  FormDescriptor, FormEditingState, FormProposalView, JSONObject, PatchOp, ProposalItem, ProposalResult,
} from '../form/types.ts'

type Proposal = { proposalId: string, payload: Fields }
export type FormBindingState = {
  bindingId: string
  connectionId: string
  instanceId: string
  descriptor: FormDescriptor
  registeredAt: number
}
export type FormProposalRecord = {
  proposalId: string
  bindingId: string
  instanceId: string
  snapshotId: string
  requestedChanges: PatchOp[]
  effectChanges: PatchOp[]
  changes: PatchOp[]
  paths: string[]
  candidate: JSONObject
  items: ProposalItem[]
  conflicts: string[]
  createdAt: number
  sequence?: number
  review?: { id: string, current: JSONObject, expiresAt: number }
}
type Access = (tool: Tool) => Promise<SessionPolicy>
type Emit = (event: Fields) => void
export type SavedDraft = Snapshot & { toolId: string, args: Fields, entryRef?: string, targetRef?: string, revision?: string, draft: Fields }
export type ToolResult =
  | {
      state: 'answered'
      data: Fields
      presentation?: { type: 'openui', snapshotId: string, surface: string }
    }
  | { state: 'dispatched', data: Fields, commandId: string, surface: string }
  | { state: 'proposed', data: Fields, proposalId: string, surface: string }
  | { state: 'rejected', reason: string, code: string }

type PresentationSnapshot = {
  id: string
  tool: Tool
  surface: Surface
  args: Fields
  data: Fields
  entryRef?: string
  expiresAt: number
}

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
    return { tool, args: structuredClone(input), entryRef,
      data: tool.surface?.dataSchema.parse(data) ?? data, binding: structuredClone(resolved.binding) }
  } catch (err) {
    throw new AgenticError(502, CODES.domainError, tool.id + ' 输出无效，' + String(err))
  }
}

/** 每条会话一份主界面。绑定和确认凭据永不进入浏览器快照。调用方按会话串行调度。 */
export function createWorkspace(actorId: string, now: () => number, emit: Emit,
  navigate: (view: ReturnType<typeof presentation>, toolId: string) => string,
  lookupTool: (id: string) => Tool) {
  let restrictedEntry = false
  let main: Page | undefined
  let preview: Page | undefined
  let draft: Fields = {}
  let proposal: Proposal | undefined
  let formBinding: FormBindingState | undefined
  let collaborationStarted = false
  let formProposal: FormProposalRecord | undefined
  let latestProposalSequence = 0
  let formProposalEpoch = 0
  let pending: Pending | undefined
  let actionPolicy: readonly string[] | undefined
  let generation = 0
  let instanceId = randomUUID()
  let draftVersion = 0
  const receipts = new Map<string, { tool: Tool, request: Submit, result: SubmissionResult }>()
  const presentations = new Map<string, PresentationSnapshot>()
  const PRESENTATION_TTL_MS = 30 * 60_000
  const MAX_PRESENTATIONS = 64

  function reset() {
    main = preview = pending = proposal = undefined
    formBinding = formProposal = undefined
    collaborationStarted = false
    latestProposalSequence = 0
    formProposalEpoch++
    draft = {}
    generation++
    instanceId = randomUUID()
    draftVersion = 0
  }

  function migratedForm() {
    return main?.tool.surface?.kind === 'form' && main.tool.surface.readable !== undefined
  }

  function legacyDraftBlocked() {
    return collaborationStarted || (formBinding !== undefined && formBinding.instanceId === instanceId) || migratedForm()
  }

  function legacyDraftMessage() {
    return migratedForm()
      ? '当前表单使用表单协作接口，请使用 form_propose 处理建议'
      : '当前表单已通过新的协作接口绑定，请使用 form_propose 处理建议'
  }

  function effectiveDescriptor(form: Form, policy: SessionPolicy, page: Page | undefined = main): FormDescriptor {
    const actions = page ? available(page, policy) : []
    const writableNames = new Set(writable(form, actions))
    const readable = (form.readable ?? []).filter(path => {
      const segments = parsePointer(path)
      return segments.length > 0 && writableNames.has(segments[0])
    })
    const declared = form.suggestible ?? form.agentFields.map(name => '/' + escapePointerSegment(name))
    const suggestible = declared.filter(path => pathIsCovered(readable, path) &&
      writableNames.has(parsePointer(path)[0]))
    const dependencies = Object.fromEntries(Object.entries(form.dependencies ?? {})
      .filter(([target]) => pathIsCovered(readable, target) && writableNames.has(parsePointer(target)[0]))
      .map(([target, deps]) => [target, deps.filter(dep => pathIsCovered(readable, dep))]))
    return descriptorFor({
      id: form.id, title: form.title, fields: form.fields.fields,
      readable, suggestible, dependencies,
    })
  }

  function publicProposal(record: FormProposalRecord): FormProposalView {
    return {
      proposalId: record.proposalId,
      bindingId: record.bindingId,
      changes: structuredClone(record.changes),
      paths: record.paths.slice(),
      items: structuredClone(record.items),
      conflicts: record.conflicts.slice(),
      createdAt: record.createdAt,
      ...(record.review ? { reviewId: record.review.id } : {}),
    }
  }

  function editingOf(surface: Form, policy: SessionPolicy): FormEditingState {
    if (surface.readable === undefined) return { supported: false, instanceId, ready: false }
    const active = formBinding?.instanceId === instanceId ? formBinding : undefined
    const descriptor = active?.descriptor ?? effectiveDescriptor(surface, policy)
    const activeProposal = active && formProposal?.bindingId === active.bindingId ? formProposal : undefined
    return {
      supported: true,
      instanceId,
      ready: !!active,
      ...(active ? { bindingId: active.bindingId, descriptor } : { descriptor }),
      ...(activeProposal ? { proposal: publicProposal(activeProposal) } : {}),
    }
  }

  function prunePresentations() {
    const current = now()
    for (const [id, snapshot] of presentations) {
      if (snapshot.expiresAt <= current) presentations.delete(id)
    }
  }

  function savePresentation(page: Page, callId?: string) {
    if (!isOpenUIConversation(page.tool.surface)) throw new Error('只有 conversation OpenUI View 可以保存展示快照')
    const surface = page.tool.surface!
    prunePresentations()
    const id = callId?.trim() || randomUUID()
    presentations.set(id, {
      id, tool: page.tool, surface,
      args: structuredClone(page.args), data: structuredClone(page.data),
      entryRef: page.entryRef, expiresAt: now() + PRESENTATION_TTL_MS,
    })
    while (presentations.size > MAX_PRESENTATIONS) presentations.delete(presentations.keys().next().value!)
    return id
  }

  function presentationOf(id: string) {
    prunePresentations()
    const snapshot = presentations.get(id)
    if (!snapshot) stale('展示结果已过期，请重新查询')
    return snapshot
  }

  function parsedInput(snapshot: PresentationSnapshot, raw: Fields, message: string) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AgenticError(400, CODES.badDraft, message + '必须为对象')
    }
    try {
      return snapshot.tool.resolver.input.parse(raw) as Fields
    } catch (error) {
      throw new AgenticError(400, CODES.badDraft,
        message + '无效，' + (error instanceof Error ? error.message : String(error)))
    }
  }

  function inputForQuery(snapshot: PresentationSnapshot, raw: Fields) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new AgenticError(400, CODES.badDraft, '查询参数必须为对象')
    }
    const filters = snapshot.surface.filters ?? {}
    const next: Fields = structuredClone(snapshot.args)
    const fields = new Map(snapshot.tool.resolver.input.fields.map(field => [field.name, field]))
    for (const [name, value] of Object.entries(raw)) {
      const field = fields.get(name)
      if (!field) throw new AgenticError(403, CODES.badMaterial, '查询包含未声明字段 ' + name)
      let normalized = value
      const filter = filters[name]
      if (filter) {
        if (field.type === 'integer' || field.type === 'number') {
          if (typeof normalized === 'string' && normalized.trim() !== '') normalized = Number(normalized)
          if (!Number.isFinite(normalized) || (field.type === 'integer' && !Number.isSafeInteger(normalized))) {
            throw new AgenticError(403, CODES.badMaterial, '筛选值无效：' + name)
          }
        }
        if (!filter.options.some(option => option.value === normalized)) {
          throw new AgenticError(403, CODES.badMaterial, '筛选值不在允许范围：' + name)
        }
      } else if (!isDeepStrictEqual(normalized, snapshot.args[name])) {
        throw new AgenticError(403, CODES.badMaterial, '只有已声明筛选项可以改变：' + name)
      }
      next[name] = normalized
    }
    for (const [name, field] of fields) {
      if (next[name] === undefined && field.default !== undefined) next[name] = field.default
    }
    return next
  }

  function presentation(page: Page, policy: SessionPolicy) {
    const surface = page.tool.surface!
    const actions = available(page, policy)
    const renderer = rendererOf(surface)
    if (renderer.type !== 'custom') throw new AgenticError(500, CODES.badPlugin, '会话界面不能进入工作区导航')
    return {
      surface: surface.id, surfaceSpec: publicSurfaceOf(surface),
      target: { kind: 'page' as const, view: renderer.id, params: structuredClone(page.data) },
      preview: page === preview,
      ...(surface.kind === 'form' ? { form: {
        generation, draftVersion, canDiscard: !restrictedEntry, draft: structuredClone(draft), proposal: structuredClone(proposal),
        instanceId,
        editing: editingOf(surface, policy),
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
        prior.entryRef !== page.entryRef || !isDeepStrictEqual(prior.args, page.args) ||
        prior.revision !== page.binding?.revision || surface.readable !== undefined) return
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
      const sameTarget = prior.tool.surface?.kind === 'form' && page.tool.surface?.kind === 'form' &&
        prior.tool.id === page.tool.id && prior.entryRef === page.entryRef &&
        isDeepStrictEqual(prior.args, page.args) && prior.binding?.targetRef === page.binding?.targetRef
      if (sameTarget && formBinding?.instanceId === instanceId) {
        const priorBinding = prior.binding
        const priorActions = actionPolicy
        const priorDescriptor = formBinding.descriptor
        const changed = !isDeepStrictEqual(priorBinding, page.binding) ||
          !isDeepStrictEqual(priorActions, policy.actions)
        main = page
        actionPolicy = policy.actions?.slice()
        if (page.tool.surface?.kind !== 'form') stale()
        const descriptor = effectiveDescriptor(page.tool.surface, policy, page)
        formBinding = { ...formBinding, descriptor }
        const invalidated = changed || !isDeepStrictEqual(priorDescriptor, descriptor)
        if (invalidated) pending = undefined
        if (invalidated) formProposal = undefined
        else if (formProposal) formProposal = { ...formProposal, bindingId: formBinding.bindingId }
        if (invalidated) formProposalEpoch++
        if (invalidated) emit({ kind: EVENTS.changed })
        return { page, policy }
      }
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
    if (legacyDraftBlocked()) stale(legacyDraftMessage())
    checkStamp({ generation, draftVersion }, stamp)
    const { page, policy } = await refresh(access)
    const payload = checkDraft(formOf(page), patch, available(page, policy), true)
    proposal = { proposalId: randomUUID(), payload }
    emit({ kind: EVENTS.proposal, ...proposal, generation, draftVersion })
    return proposal.proposalId
  }

  async function invoke(tool: Tool, raw: Fields, access: Access, scope?: { entryRef?: string, prior?: SavedDraft },
    stamp?: Snapshot, callId?: string): Promise<ToolResult> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AgenticError(400, CODES.badDraft, '工具参数必须为对象')
    const { draft: patch, ...withPresentation } = raw
    const args = isOpenUIConversation(tool.surface)
      ? Object.fromEntries(Object.entries(withPresentation).filter(([name]) => name !== 'card'))
      : withPresentation
    if (scope) restrictedEntry = !!scope.entryRef
    if (patch !== undefined && tool.surface?.kind !== 'form') throw new AgenticError(400, CODES.noDraft, '此工具不收草稿')
    const migratedTarget = tool.surface?.kind === 'form' && tool.surface.readable !== undefined
    if (patch !== undefined && (legacyDraftBlocked() || migratedTarget)) {
      throw new AgenticError(409, CODES.staleWorkspace,
        migratedTarget ? '当前表单使用表单协作接口，请使用 form_propose 处理建议' : legacyDraftMessage())
    }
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
    if (isOpenUIConversation(tool.surface)) {
      const snapshotId = savePresentation(page, callId)
      return {
        state: 'answered', data,
        presentation: { type: 'openui', snapshotId, surface: tool.surface.id },
      }
    }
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
    if (legacyDraftBlocked()) stale(legacyDraftMessage())
    checkStamp({ generation, draftVersion }, stamp)
    const { page, policy } = await refresh(access)
    draft = checkDraft(formOf(page), fields, available(page, policy))
    draftVersion++
    proposal = pending = undefined
    emit({ kind: EVENTS.changed, generation, draftVersion })
    return { generation, draftVersion }
  }

  async function settle(proposalId: string, outcome: string, access: Access) {
    if (legacyDraftBlocked()) stale(legacyDraftMessage())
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
      if (formBinding?.instanceId === instanceId) {
        const binding = formBinding
        try {
          const latest = await read(page.tool, page.args, actorId, access, page.entryRef)
          const latestPolicy = await access(latest.tool)
          const sameTarget = latest.tool.id === page.tool.id && latest.entryRef === page.entryRef &&
            latest.binding?.targetRef === page.binding?.targetRef && latest.tool.surface?.kind === 'form'
          if (sameTarget && available(latest, latestPolicy).length > 0) {
            main = latest
            actionPolicy = latestPolicy.actions?.slice()
            formBinding = { ...binding, descriptor: effectiveDescriptor(latest.tool.surface as Form, latestPolicy, latest) }
            // 业务提交已经改变材料，采用旧建议前必须重新读取并生成。
            formProposal = undefined
            formProposalEpoch++
            pending = undefined
            emit({ kind: EVENTS.changed })
            return next.result
          }
        } catch { /* 写入已成功；刷新失败时按办理结束清理，保留回执。 */ }
        reset()
        try {
          main = await read(page.tool, page.args, actorId, access, page.entryRef)
          actionPolicy = policy.actions?.slice()
          if (main.binding?.targetRef !== page.binding?.targetRef) reset()
        } catch { /* 提交已完成，刷新失败时保留回执并清空旧权限。 */ }
        emit({ kind: EVENTS.committed, submissionId: request.submissionId, actionId: request.actionId })
        return next.result
      }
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
    get formInstanceId() { return instanceId },
    get activeFormBinding() { return formBinding },
    get activeFormProposal() { return formProposal },
    async bindForm(input: {
      bindingId: string, connectionId: string, descriptor: FormDescriptor,
    }, access: Access) {
      if (!main || main.tool.surface?.kind !== 'form') {
        throw new AgenticError(409, CODES.staleWorkspace, '当前没有可绑定的表单')
      }
      const form = main.tool.surface
      if (form.readable === undefined) {
        throw new AgenticError(400, CODES.badPlugin, '该表单未声明协作读取范围')
      }
      const policy = await access(main.tool)
      if (input.descriptor.id !== form.id) {
        throw new AgenticError(400, CODES.badDraft, '表单描述与当前界面不一致')
      }
      const descriptor = effectiveDescriptor(form, policy, main)
      formBinding = {
        bindingId: input.bindingId,
        connectionId: input.connectionId,
        instanceId,
        descriptor,
        registeredAt: now(),
      }
      collaborationStarted = true
      formProposal = undefined
      latestProposalSequence = 0
      formProposalEpoch++
      proposal = undefined
      emit({ kind: EVENTS.changed })
      return {
        bindingId: input.bindingId,
        instanceId,
        descriptor: structuredClone(descriptor),
      }
    },
    async unbindForm(input: { bindingId: string, connectionId?: string }, access?: Access): Promise<boolean> {
      if (!formBinding || formBinding.bindingId !== input.bindingId ||
          (input.connectionId !== undefined && formBinding.connectionId !== input.connectionId)) return false
      if (access && main) await access(main.tool)
      formBinding = undefined
      formProposal = undefined
      formProposalEpoch++
      emit({ kind: EVENTS.changed })
      return true
    },
    async formBindingTarget(access: Access) {
      const { page, policy } = await refresh(access)
      const form = page.tool.surface
      if (form?.kind !== 'form') throw new AgenticError(409, CODES.staleWorkspace, '当前没有可绑定的表单')
      if (page.binding?.targetRef !== main?.binding?.targetRef) stale()
      return {
        form, page, policy,
        offers: available(page, policy),
        generation,
        instanceId,
        proposalEpoch: formProposalEpoch,
      }
    },
    async formEditContext(access: Access) {
      const target = await this.formBindingTarget(access)
      if (!formBinding || formBinding.instanceId !== instanceId) {
        throw new AgenticError(409, CODES.staleWorkspace, '表单尚未就绪或绑定已失效')
      }
      return { ...target, binding: formBinding }
    },
    async setFormProposal(input: {
      bindingId: string, snapshotId: string, requestedChanges: PatchOp[], effectChanges: PatchOp[],
      changes: PatchOp[], paths: string[], candidate: JSONObject,
      items: ProposalItem[], conflicts: string[], createdAt: number, sequence?: number, proposalEpoch?: number,
    }, access: Access) {
      if (!main || main.tool.surface?.kind !== 'form' || !formBinding ||
          formBinding.instanceId !== instanceId || formBinding.bindingId !== input.bindingId) stale()
      await access(main.tool)
      if (input.proposalEpoch !== undefined && input.proposalEpoch !== formProposalEpoch) {
        stale('表单状态已变化，请重新生成建议')
      }
      if (input.sequence !== undefined) {
        if (input.sequence < latestProposalSequence) stale('建议已被更新的建议替换')
        latestProposalSequence = input.sequence
      }
      const record: FormProposalRecord = {
        proposalId: randomUUID(),
        ...input,
        instanceId,
        requestedChanges: structuredClone(input.requestedChanges),
        effectChanges: structuredClone(input.effectChanges),
        changes: structuredClone(input.changes),
        candidate: structuredClone(input.candidate),
        items: structuredClone(input.items),
        paths: input.paths.slice(),
        conflicts: input.conflicts.slice(),
      }
      formProposal = record
      emit({ kind: EVENTS.changed })
      return publicProposal(record)
    },
    async setFormReview(proposalId: string, input: { id: string, current: JSONObject, expiresAt: number }, access: Access) {
      if (!formProposal || formProposal.proposalId !== proposalId) stale()
      if (main) await access(main.tool)
      formProposal.review = structuredClone(input)
      emit({ kind: EVENTS.changed })
      return publicProposal(formProposal)
    },
    async clearFormProposal(proposalId: string, access: Access) {
      if (!formProposal || formProposal.proposalId !== proposalId) stale()
      if (main) await access(main.tool)
      formProposal = undefined
      formProposalEpoch++
      emit({ kind: EVENTS.changed })
    },
    async confirmationPlan(confirmationId: string, access: Access) {
      if (!main) stale()
      const { page, policy } = await refresh(access)
      if (!pending || !confirmationId || pending.id !== confirmationId || pending.expiresAt <= now()) {
        throw new AgenticError(409, CODES.confirmationInvalid, '确认已失效')
      }
      if (!formBinding || formBinding.instanceId !== instanceId) return { bound: false as const }
      const offer = available(page, policy).find(item => item.actionId === pending!.request.actionId)
      if (!offer) throw new AgenticError(403, CODES.actionNotOffered, '表单未授权此操作')
      return {
        bound: true as const,
        bindingId: formBinding.bindingId,
        connectionId: formBinding.connectionId,
        actionId: pending.request.actionId,
        writable: offer.writable.slice(),
        fields: structuredClone(pending.request.fields),
      }
    },
    async confirmWithFields(
      confirmationId: string, fields: Fields, submissionId: string, access: Access,
    ): Promise<SubmissionResult> {
      if (!pending || !confirmationId || pending.id !== confirmationId || pending.expiresAt <= now()) {
        throw new AgenticError(409, CODES.confirmationInvalid, '确认已失效')
      }
      if (!main) stale()
      const approval = pending
      const { page, policy } = await refresh(access)
      if (!pending || pending.id !== confirmationId) throw new AgenticError(409, CODES.confirmationInvalid, '确认已失效')
      const form = formOf(page)
      const offer = available(page, policy).find(item => item.actionId === approval.request.actionId)
      if (!offer) throw new AgenticError(403, CODES.actionNotOffered, '表单未授权此操作')
      const current = checkDraft(form, fields, [offer], false)
      const before = checkDraft(form, approval.request.fields, [offer], false)
      if (isDeepStrictEqual(current, before)) return submit(approval.request, access, confirmationId)
      pending = undefined
      return submit({
        generation, draftVersion, actionId: approval.request.actionId,
        submissionId, fields: current,
      }, access)
    },
    restrictEntry() { restrictedEntry = true },
    get stamp() { return { generation, draftVersion } },
    get toolId() { return main?.tool.id },
    async openPresentation(toolId: string, args: Fields, callId: string, toolArgs: Fields, access: Access) {
      const snapshot = presentationOf(callId)
      if (snapshot.tool.id !== toolId) throw new AgenticError(403, CODES.badMaterial, '展示结果不属于该工具')
      await access(snapshot.tool)
      const actual = parsedInput(snapshot, toolArgs, '已授权的工具参数')
      if (!isDeepStrictEqual(actual, snapshot.args)) {
        throw new AgenticError(403, CODES.badMaterial, '已授权的工具参数与展示快照不一致')
      }
      const parsed = parsedInput(snapshot, inputForQuery(snapshot, args), '首屏查询参数')
      if (!isDeepStrictEqual(parsed, snapshot.args)) {
        throw new AgenticError(403, CODES.badMaterial, '首屏查询条件与实际授权调用不一致')
      }
      return {
        snapshotId: snapshot.id, surface: snapshot.surface.id,
        data: structuredClone(snapshot.data),
      }
    },
    async refetchPresentation(callId: string, args: Fields, access: Access) {
      const snapshot = presentationOf(callId)
      await access(snapshot.tool)
      const next = inputForQuery(snapshot, args)
      const page = await read(snapshot.tool, next, actorId, access, snapshot.entryRef)
      if (presentations.get(callId) !== snapshot) stale('展示结果已经变化，请重新查询')
      presentations.set(callId, {
        ...snapshot, args: structuredClone(page.args), data: structuredClone(page.data),
        expiresAt: now() + PRESENTATION_TTL_MS,
      })
      return { snapshotId: callId, surface: snapshot.surface.id, data: structuredClone(page.data) }
    },
    async navigatePresentation(callId: string, linkId: string, rowId: unknown, access: Access) {
      const snapshot = presentationOf(callId)
      await access(snapshot.tool)
      const link = snapshot.surface.rowLinks?.find(item => item.id === linkId)
      if (!link) throw new AgenticError(403, CODES.badMaterial, '展示结果没有这个行入口')
      const source = snapshot.data[link.source]
      if (!Array.isArray(source)) throw new AgenticError(502, CODES.domainError, '展示结果缺少行数据')
      const sourceField = Object.values(link.argsFromRow)[0]
      const matches = source.filter(row => row && typeof row === 'object' &&
        String((row as Fields)[sourceField]) === String(rowId))
      if (matches.length !== 1) throw new AgenticError(403, CODES.badMaterial, '行标识无效或不唯一')
      const row = matches[0] as Fields
      const targetArgs = Object.fromEntries(Object.entries(link.argsFromRow).map(([targetField, rowField]) => [targetField, row[rowField]]))
      const target = lookupTool(link.targetTool)
      return invoke(target, targetArgs, access)
    },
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

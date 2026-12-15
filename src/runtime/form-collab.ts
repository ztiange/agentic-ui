/** Cross-end form collaboration. All browser waits happen outside the session serial queue. */
import { AgenticError, CODES, correlationId } from '../protocol.ts'
import type { Form, Tool } from '../application.ts'
import type { SessionPolicy } from '../ports.ts'
import type { ActionOffer } from '../application.ts'
import type {
  ApplyResult, ExpectedValue, FormChanges, FormDescriptor, FormProposalView, Issue, JSONObject,
  PatchOp, ProposalItem, ProposalResult, ValidationResult,
} from '../form/types.ts'
import {
  applyPatch, assertChangesAllowed, assertSchemaAllowed, cloneJson, compareProposal, diffPaths,
  expectedFromCurrent, FormChangeError, isJSONValue, isPlainObject, jsonEqual, normalizeApplyResult,
  normalizeFormChanges, normalizeValidationResult, pathIsCovered, pathIsReadable, projectValues, validateFieldValue,
  validateExpected, watchedPaths,
} from '../form/core.ts'
import type { WorkspaceState } from './workspace.ts'

type Access = (tool: Tool) => Promise<SessionPolicy>
type WithSession = <T>(sessionId: string, fn: (ws: WorkspaceState, access: Access) => Promise<T>) => Promise<T>

type SnapshotRecord = {
  id: string
  sessionId: string
  bindingId: string
  instanceId: string
  descriptor: FormDescriptor
  values: JSONObject
  createdAt: number
  contextRef?: string
  source: 'send' | 'reread' | 'reference'
}

type PendingRequest = {
  requestId: string
  sessionId: string
  connectionId: string
  bindingId: string
  operation: 'read' | 'validate' | 'apply'
  fingerprint: string
  promise: Promise<unknown>
  resolve(value: unknown): void
  reject(error: unknown): void
  timer: ReturnType<typeof setTimeout>
}

type ExplicitReference = {
  sessionId: string
  bindingId: string
  instanceId: string
  connectionId: string
  createdAt: number
}

type Outcome = {
  state: string
  proposalId?: string
  paths?: string[]
  at: number
}
type ApplyOutcome =
  | { state: 'applied', paths: string[] }
  | { state: 'unchanged', kept?: true }
  | { state: 'stale' }
  | { state: 'rejected', issues: Issue[], uncertain?: true }
  | {
      state: 'conflict'
      paths?: string[]
      proposalId?: string
      reviewId?: string
      items?: ProposalItem[]
      conflicts?: string[]
    }

export type FormHttpBody = Record<string, unknown> & { sessionId: string }

export function createFormCollaboration(options: {
  now(): number
  timeoutMs?: number
  withSession: WithSession
  workspaceOf(sessionId: string): WorkspaceState | undefined
  publishTo(sessionId: string, connectionId: string, event: Record<string, unknown>): number
  hasConnection(sessionId: string, connectionId: string): boolean
}) {
  const timeoutMs = options.timeoutMs ?? 10_000
  const snapshots = new Map<string, SnapshotRecord>()
  const contextReads = new Map<string, string>()
  const explicitReferences = new Map<string, ExplicitReference>()
  const sessionBindings = new Map<string, { bindingId: string, instanceId: string }>()
  const pending = new Map<string, PendingRequest>()
  const requestFingerprints = new Map<string, {
    fingerprint: string, key: string, proposalId: string, decision?: string, reviewId?: string,
    payload: Record<string, unknown>
  }>()
  const applyReceipts = new Map<string, {
    fingerprint: string, proposalId: string, decision?: string, reviewId?: string, result: ApplyOutcome
  }>()
  const applyFlights = new Map<string, {
    proposalId: string, decision?: 'use-proposal' | 'keep-current', reviewId?: string,
    promise: Promise<ApplyOutcome>
  }>()
  const outcomes = new Map<string, Outcome>()
  const REVIEW_TTL_MS = 120_000
  const SNAPSHOT_TTL_MS = 30 * 60_000
  const MAX_SNAPSHOTS = 256
  let proposalSequence = 0

  function keyOf(sessionId: string, contextRef: string): string {
    return sessionId + '\u0000' + contextRef
  }

  function pruneSnapshots() {
    const current = options.now()
    for (const [id, snapshot] of snapshots) {
      if (current - snapshot.createdAt > SNAPSHOT_TTL_MS) snapshots.delete(id)
    }
    while (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value!)
    for (const [key, snapshotId] of contextReads) {
      if (!snapshots.has(snapshotId)) contextReads.delete(key)
    }
  }

  function offline(message = '当前表单页面未连接，无法完成操作'): never {
    throw new AgenticError(503, CODES.formUnavailable, message)
  }

  function stale(message = '表单绑定已失效，请重新读取'): never {
    throw new AgenticError(409, CODES.staleWorkspace, message)
  }

  function requestRemote(
    sessionId: string,
    bindingId: string,
    connectionId: string,
    operation: 'read' | 'validate' | 'apply',
    payload: Record<string, unknown>,
    requestedId?: string,
  ): Promise<unknown> {
    const requestId = requestedId?.trim() || correlationId('form-' + operation)
    const fingerprint = JSON.stringify([operation, bindingId, payload])
    const existing = pending.get(requestId)
    if (existing) {
      if (existing.fingerprint !== fingerprint || existing.bindingId !== bindingId || existing.sessionId !== sessionId) {
        throw new AgenticError(409, CODES.formRejected, '同一请求编号不能用于不同内容')
      }
      return existing.promise
    }
    if (!options.hasConnection(sessionId, connectionId)) {
      return Promise.reject(new AgenticError(503, CODES.formUnavailable, '当前表单页面未连接'))
    }
    let resolve!: (value: unknown) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<unknown>((ok, fail) => { resolve = ok; reject = fail })
    const timer = setTimeout(() => {
      if (!pending.delete(requestId)) return
      reject(new AgenticError(504, CODES.formUnavailable, '表单页面响应超时'))
    }, timeoutMs)
    timer.unref?.()
    const item: PendingRequest = {
      requestId, sessionId, connectionId, bindingId, operation, fingerprint, promise, resolve, reject, timer,
    }
    pending.set(requestId, item)
    const delivered = options.publishTo(sessionId, connectionId, {
      kind: 'form-request',
      requestId,
      bindingId,
      operation,
      payload,
    })
    if (delivered === 0) {
      clearTimeout(timer)
      pending.delete(requestId)
      reject(new AgenticError(503, CODES.formUnavailable, '当前表单页面未连接'))
    }
    return promise
  }

  function settlePending(requestId: string, ok: boolean, result: unknown, error?: string): void {
    const item = pending.get(requestId)
    if (!item) return
    clearTimeout(item.timer)
    pending.delete(requestId)
    if (ok) item.resolve(result)
    else item.reject(new AgenticError(409, CODES.formRejected, error?.trim() || '表单适配器拒绝了请求'))
  }

  function onDisconnected(sessionId: string, connectionId: string): void {
    const reference = explicitReferences.get(sessionId)
    if (reference?.connectionId === connectionId) explicitReferences.delete(sessionId)
    for (const [id, item] of pending) {
      if (item.sessionId !== sessionId || item.connectionId !== connectionId) continue
      clearTimeout(item.timer)
      pending.delete(id)
      item.reject(new AgenticError(503, CODES.formUnavailable, '表单页面连接已断开'))
    }
  }

  async function validateSnapshotAgainstContext(
    sessionId: string,
    expected: { bindingId: string, instanceId: string },
    descriptor: FormDescriptor,
    values: JSONObject,
  ) {
    return options.withSession(sessionId, async (ws, access) => {
      const context = await ws.formEditContext(access)
      if (context.binding.bindingId !== expected.bindingId || context.instanceId !== expected.instanceId) stale()
      if (!jsonEqual(context.binding.descriptor, descriptor)) stale('表单权限或结构已变化，请重新读取')
      void values
      return context
    })
  }

  async function readRemoteValues(
    sessionId: string,
    expected: { bindingId: string, instanceId: string, connectionId: string, descriptor: FormDescriptor },
  ): Promise<JSONObject> {
    const raw = await requestRemote(sessionId, expected.bindingId, expected.connectionId, 'read', {})
    if (!isPlainObject(raw) || !isJSONValue(raw)) {
      throw new AgenticError(409, CODES.formRejected, '表单读取结果不是合法 JSON 对象')
    }
    const projected = projectValues(raw as JSONObject, expected.descriptor.readable)
    await validateSnapshotAgainstContext(sessionId, expected, expected.descriptor, projected)
    return projected
  }

  async function readRawValues(
    sessionId: string,
    input: { bindingId?: string, connectionId?: string } = {},
  ): Promise<JSONObject> {
    const context = await prepareBinding(sessionId, input)
    const raw = await requestRemote(sessionId, context.binding.bindingId, context.binding.connectionId, 'read', {})
    if (!isPlainObject(raw) || !isJSONValue(raw)) {
      throw new AgenticError(409, CODES.formRejected, '表单读取结果不是合法 JSON 对象')
    }
    await validateSnapshotAgainstContext(sessionId, context.binding, context.binding.descriptor, raw as JSONObject)
    return cloneJson(raw as JSONObject)
  }

  async function prepareBinding(sessionId: string, requested?: { bindingId?: string, connectionId?: string }) {
    return options.withSession(sessionId, async (ws, access) => {
      const context = await ws.formEditContext(access)
      if (requested?.bindingId && context.binding.bindingId !== requested.bindingId) stale()
      if (requested?.connectionId && context.binding.connectionId !== requested.connectionId) stale()
      return context
    })
  }

  async function storeSnapshot(
    sessionId: string,
    context: Awaited<ReturnType<typeof validateSnapshotAgainstContext>>,
    values: JSONObject,
    input: { contextRef?: string, source: SnapshotRecord['source'] },
  ): Promise<SnapshotRecord> {
    return options.withSession(sessionId, async (ws, access) => {
      const current = await ws.formEditContext(access)
      if (current.binding.bindingId !== context.binding.bindingId ||
          current.instanceId !== context.instanceId) stale()
      const snapshot: SnapshotRecord = {
        id: correlationId('form-read'),
        sessionId,
        bindingId: current.binding.bindingId,
        instanceId: current.instanceId,
        descriptor: structuredClone(current.binding.descriptor),
        values: cloneJson(values),
        createdAt: options.now(),
        ...(input.contextRef ? { contextRef: input.contextRef } : {}),
        source: input.source,
      }
      snapshots.set(snapshot.id, snapshot)
      if (input.contextRef) contextReads.set(keyOf(sessionId, input.contextRef), snapshot.id)
      pruneSnapshots()
      return snapshot
    })
  }

  async function freshRead(
    sessionId: string,
    input: { contextRef?: string, bindingId?: string, connectionId?: string, source: SnapshotRecord['source'] },
  ): Promise<SnapshotRecord> {
    const context = await prepareBinding(sessionId, input)
    const values = await readRemoteValues(sessionId, context.binding)
    return storeSnapshot(sessionId, context, values, { contextRef: input.contextRef, source: input.source })
  }

  async function getValues(sessionId: string, input: { contextRef?: string } = {}): Promise<JSONObject> {
    const snapshot = await freshRead(sessionId, { ...input, source: 'reread' })
    return cloneJson(snapshot.values)
  }

  async function capture(sessionId: string, body: FormHttpBody) {
    const bindingId = typeof body.bindingId === 'string' && body.bindingId.trim() ? body.bindingId.trim() : undefined
    const connectionId = typeof body.connectionId === 'string' && body.connectionId.trim() ? body.connectionId.trim() : undefined
    const contextRef = typeof body.contextRef === 'string' && body.contextRef.trim() ? body.contextRef.trim() : undefined
    const mode = body.mode === 'reference' ? 'reference' : 'send'
    const context = await prepareBinding(sessionId, { bindingId, connectionId })
    if (mode === 'reference') {
      if (!options.hasConnection(sessionId, context.binding.connectionId)) {
        offline('当前表单页面未连接，无法引用')
      }
      explicitReferences.set(sessionId, {
        sessionId, bindingId: context.binding.bindingId, connectionId: context.binding.connectionId,
        instanceId: context.instanceId, createdAt: options.now(),
      })
      return {
        armed: true,
        bindingId: context.binding.bindingId,
        instanceId: context.instanceId,
      }
    }
    const values = await readRemoteValues(sessionId, context.binding)
    const snapshot = await storeSnapshot(sessionId, context, values, {
      contextRef,
      source: 'send',
    })
    explicitReferences.delete(sessionId)
    return { snapshotId: snapshot.id, bindingId: context.binding.bindingId, instanceId: context.instanceId }
  }

  async function consumeExplicitReference(sessionId: string, messageId: string): Promise<boolean> {
    if (!messageId?.trim()) return false
    const reference = explicitReferences.get(sessionId)
    if (!reference) return false
    explicitReferences.delete(sessionId)
    const workspace = options.workspaceOf(sessionId)
    const active = workspace?.activeFormBinding
    if (!workspace || !active || active.bindingId !== reference.bindingId ||
        workspace.formInstanceId !== reference.instanceId) return false
    try {
      const context = await prepareBinding(sessionId, {
        bindingId: reference.bindingId, connectionId: reference.connectionId,
      })
      if (context.instanceId !== reference.instanceId) return false
      const values = await readRemoteValues(sessionId, context.binding)
      await storeSnapshot(sessionId, context, values, {
        contextRef: messageId,
        source: 'reference',
      })
      return true
    } catch {
      return false
    }
  }

  function promptSection(sessionId: string, contextRef?: string): string {
    if (!contextRef) return ''
    const snapshotId = contextReads.get(keyOf(sessionId, contextRef))
    if (!snapshotId) return ''
    const snapshot = snapshots.get(snapshotId)
    if (!snapshot) return ''
    const workspace = options.workspaceOf(sessionId)
    const active = workspace?.activeFormBinding
    if (!workspace || !active || active.bindingId !== snapshot.bindingId ||
        workspace.formInstanceId !== snapshot.instanceId) return ''
    const descriptor = active.descriptor
    const visible = projectValues(snapshot.values, descriptor.readable)
    const sections = [
      '当前表单快照（此消息发送时读取，后续手动修改不会改变它）',
      '表单：' + descriptor.id + ' · ' + descriptor.title,
      'JSON Schema：' + JSON.stringify(descriptor.schema),
      '可建议路径：' + JSON.stringify(descriptor.suggestible),
      ...(descriptor.dependencies && Object.keys(descriptor.dependencies).length
        ? ['依赖：' + JSON.stringify(descriptor.dependencies)] : []),
      '当前值：' + JSON.stringify(visible),
      '需要修改时调用 form_propose，在 changes 中传入字段对象或 JSON Patch；需要最新值时可先调用 form_get_values 主动重读。采用、忽略与提交都由用户完成。',
    ]
    const outcome = outcomes.get(sessionId)
    if (outcome) {
      sections.push('上次建议处理：' + JSON.stringify(outcome))
    }
    return sections.join('\n')
  }

  function proposalError(error: unknown): ProposalResult {
    if (error instanceof FormChangeError) {
      return { state: 'rejected', reason: error.message, issues: [{ ...(error.path ? { path: error.path } : {}), message: error.message }] }
    }
    if (error instanceof AgenticError) {
      if (error.code === CODES.staleWorkspace) return { state: 'stale', reason: error.message }
      if (error.data && isPlainObject(error.data) && Array.isArray(error.data.issues)) {
        return { state: 'rejected', reason: error.message, issues: error.data.issues as Issue[] }
      }
      return { state: error.code === CODES.formUnavailable ? 'stale' : 'rejected', reason: error.message }
    }
    return { state: 'rejected', reason: error instanceof Error ? error.message : '无法提出建议' }
  }

  async function validateThroughAdapter(
    sessionId: string, bindingId: string, connectionId: string, changes: PatchOp[],
  ): Promise<ValidationResult> {
    const raw = await requestRemote(sessionId, bindingId, connectionId, 'validate', { changes })
    return normalizeValidationResult(raw)
  }

  function publicIssues(issues: readonly Issue[], descriptor: FormDescriptor): Issue[] {
    return issues.map(issue => issue.path && !pathIsReadable(descriptor.readable, issue.path)
      ? { message: '该字段当前不可读取或修改' }
      : { ...issue })
  }

  async function propose(
    sessionId: string,
    rawChanges: FormChanges,
    input: { contextRef?: string, snapshotId?: string, requireSnapshot?: boolean } = {},
  ): Promise<ProposalResult> {
    const sequence = ++proposalSequence
    try {
      const ops = normalizeFormChanges(rawChanges)
      let snapshot: SnapshotRecord | undefined
      if (input.snapshotId) snapshot = snapshots.get(input.snapshotId)
      else if (input.contextRef) snapshot = snapshots.get(contextReads.get(keyOf(sessionId, input.contextRef)) ?? '')
      if (snapshot && snapshot.sessionId !== sessionId) snapshot = undefined
      if (!snapshot) {
        if (input.requireSnapshot) {
          return { state: 'stale', reason: '当前消息没有绑定的表单快照，请重新读取或发送消息' }
        }
        snapshot = await freshRead(sessionId, { contextRef: input.contextRef, source: 'reread' })
      }
      const context = await prepareBinding(sessionId, { bindingId: snapshot.bindingId })
      if (context.instanceId !== snapshot.instanceId || snapshot.sessionId !== sessionId) {
        return { state: 'stale', reason: '表单实例已变化，请重新读取' }
      }
      const proposalEpoch = context.proposalEpoch
      const descriptor = context.binding.descriptor
      const original = projectValues(snapshot.values, descriptor.readable)
      const requestedChanges = ops.slice()
      const effectChanges: PatchOp[] = []
      let candidate = applyPatch(original, ops)
      assertChangesAllowed(ops, descriptor, context.form.fields.fields, original, candidate)
      assertSchemaAllowed(ops, context.form.fields.fields, original, candidate, descriptor.readable)
      let validation = await validateThroughAdapter(sessionId, context.binding.bindingId, context.binding.connectionId, ops)
      if (!validation.valid) {
        const issues = publicIssues(validation.issues, descriptor)
        return { state: 'rejected', reason: issues[0]?.message ?? '建议未通过校验', issues }
      }
      for (let round = 0; validation.valid && validation.effects?.length; round += 1) {
        if (round >= 8) return { state: 'rejected', reason: '字段联动未能收敛' }
        const effects = normalizeFormChanges(validation.effects)
        const nextCandidate = applyPatch(candidate, effects)
        assertChangesAllowed(effects, { ...descriptor, suggestible: descriptor.readable },
          context.form.fields.fields, candidate, nextCandidate)
        assertSchemaAllowed(effects, context.form.fields.fields, candidate, nextCandidate, descriptor.readable)
        if (jsonEqual(nextCandidate, candidate)) {
          validation = { valid: true }
          break
        }
        ops.push(...effects)
        effectChanges.push(...effects)
        candidate = nextCandidate
        validation = await validateThroughAdapter(
          sessionId, context.binding.bindingId, context.binding.connectionId, ops,
        )
        if (!validation.valid) {
          const issues = publicIssues(validation.issues, descriptor)
          return { state: 'rejected', reason: issues[0]?.message ?? '建议未通过校验', issues }
        }
      }
      if (validation.valid && validation.effects?.length) {
        let stable = true
        try {
          const again = applyPatch(candidate, validation.effects)
          stable = jsonEqual(again, candidate)
        } catch {
          stable = false
        }
        if (!stable) return { state: 'rejected', reason: '字段联动未能收敛' }
      }
      const current = await readRemoteValues(sessionId, context.binding)
      const paths = watchedPaths(ops, original, candidate, descriptor)
      const comparison = compareProposal(original, current, candidate, paths)
      const currentContext = await prepareBinding(sessionId, { bindingId: context.binding.bindingId })
      if (currentContext.instanceId !== context.instanceId ||
          !jsonEqual(currentContext.binding.descriptor, descriptor)) {
        return { state: 'stale', reason: '表单实例、权限或结构已变化，请重新读取' }
      }
      const view = await options.withSession(sessionId, async (ws, access) => {
        return ws.setFormProposal({
          bindingId: context.binding.bindingId,
          snapshotId: snapshot.id,
          requestedChanges,
          effectChanges,
          changes: ops,
          paths,
          candidate,
          items: comparison.items,
          conflicts: comparison.conflicts,
          createdAt: options.now(),
          sequence,
          proposalEpoch,
        }, access)
      })
      return { state: 'proposed', proposalId: view.proposalId }
    } catch (error) {
      return proposalError(error)
    }
  }

  function publicResult(state: ApplyResult['state'], paths?: string[], issues?: Issue[]): ApplyOutcome {
    return state === 'applied'
      ? { state, paths: paths ?? [] }
      : state === 'conflict'
        ? { state, paths: paths ?? [] }
        : state === 'rejected'
          ? { state, issues: issues ?? [] }
          : { state }
  }

  async function apply(sessionId: string, body: FormHttpBody): Promise<ApplyOutcome> {
    const proposalId = requireString(body.proposalId, 'proposalId')
    const bindingId = requireString(body.bindingId, 'bindingId')
    const connectionId = requireString(body.connectionId, 'connectionId')
    const decision: 'use-proposal' | 'keep-current' | undefined =
      body.decision === 'use-proposal' || body.decision === 'keep-current' ? body.decision : undefined
    const reviewId = typeof body.reviewId === 'string' && body.reviewId.trim() ? body.reviewId.trim() : undefined
    const requestedApplyId = typeof body.requestId === 'string' && body.requestId.trim() ? body.requestId.trim() : undefined
    const input = { proposalId, bindingId, connectionId, decision, reviewId, requestedApplyId }
    if (!requestedApplyId) return applyOnce(sessionId, input)
    const flightKey = [sessionId, bindingId, requestedApplyId].join('\u0000')
    const active = applyFlights.get(flightKey)
    if (active) {
      if (active.proposalId === proposalId && active.decision === decision && active.reviewId === reviewId) {
        return active.promise
      }
      return { state: 'rejected', issues: [{ message: '同一请求编号不能用于不同内容' }] }
    }
    const entry = {
      proposalId,
      decision,
      reviewId,
      promise: undefined as unknown as Promise<ApplyOutcome>,
    }
    entry.promise = applyOnce(sessionId, input).finally(() => {
      if (applyFlights.get(flightKey) === entry) applyFlights.delete(flightKey)
    })
    applyFlights.set(flightKey, entry)
    return entry.promise
  }

  async function applyOnce(sessionId: string, input: {
    proposalId: string
    bindingId: string
    connectionId: string
    decision?: 'use-proposal' | 'keep-current'
    reviewId?: string
    requestedApplyId?: string
  }): Promise<ApplyOutcome> {
    const { proposalId, bindingId, connectionId, decision, reviewId, requestedApplyId } = input

    const prepared = await options.withSession(sessionId, async (ws, access) => {
      const context = await ws.formEditContext(access)
      if (context.binding.bindingId !== bindingId || context.binding.connectionId !== connectionId) stale()
      if (requestedApplyId) {
        const key = sessionId + '\u0000' + bindingId + '\u0000' + requestedApplyId
        const receipt = applyReceipts.get(key)
        if (receipt) {
          if (receipt.proposalId === proposalId && receipt.decision === decision && receipt.reviewId === reviewId) {
            return { context, proposal: undefined, replay: structuredClone(receipt.result) }
          }
          return {
            context, proposal: undefined,
            replay: { state: 'rejected' as const, issues: [{ message: '同一请求编号不能用于不同内容' }] },
          }
        }
      }
      const proposal = ws.activeFormProposal
      if (proposal && proposal.proposalId === proposalId && proposal.bindingId === bindingId) {
        return { context, proposal: structuredClone(proposal), replay: undefined as ApplyOutcome | undefined }
      }
      stale('建议已失效')
    })
    if (prepared.replay) return prepared.replay
    if (!prepared.proposal) stale('建议已失效')

    const requestId = requestedApplyId || correlationId('apply')
    const requestKey = sessionId + '\u0000' + bindingId + '\u0000' + requestId
    const receiptFingerprint = JSON.stringify([
      proposalId, decision ?? null, reviewId ?? null, prepared.proposal.changes,
    ])
    function storeReceipt(
      key: string, fingerprint: string, proposal: string, choice: string | undefined,
      review: string | undefined, result: ApplyOutcome,
    ) {
      requestFingerprints.delete(key)
      applyReceipts.set(key, {
        fingerprint, proposalId: proposal, decision: choice, reviewId: review, result: structuredClone(result),
      })
      while (applyReceipts.size > 256) applyReceipts.delete(applyReceipts.keys().next().value!)
    }

    if (decision === 'keep-current') {
      await options.withSession(sessionId, async (ws, access) => {
        const proposal = ws.activeFormProposal
        if (!proposal || proposal.proposalId !== proposalId || proposal.bindingId !== bindingId) stale('建议已失效')
        if (reviewId && (!proposal.review || proposal.review.id !== reviewId || proposal.review.expiresAt <= options.now())) {
          stale('冲突核对已失效')
        }
        await ws.clearFormProposal(proposalId, access)
      })
      const result: ApplyOutcome = { state: 'unchanged', kept: true }
      storeReceipt(requestKey, receiptFingerprint, proposalId, decision, reviewId, result)
      outcomes.set(sessionId, { state: 'conflict-kept', proposalId, at: options.now() })
      return result
    }

    const descriptor = prepared.context.binding.descriptor
    const rawOriginal = snapshots.get(prepared.proposal.snapshotId)?.values
    if (!rawOriginal) stale('建议依据的快照已失效')
    const original = projectValues(rawOriginal, descriptor.readable)
    const candidate = projectValues(prepared.proposal.candidate, descriptor.readable)
    const fields = prepared.context.form.fields.fields
    try {
      assertChangesAllowed(prepared.proposal.requestedChanges, descriptor, fields, original, candidate)
      assertChangesAllowed(prepared.proposal.effectChanges,
        { ...descriptor, suggestible: descriptor.readable }, fields, original, candidate)
      assertSchemaAllowed(
        [...prepared.proposal.requestedChanges, ...prepared.proposal.effectChanges],
        fields, original, candidate, descriptor.readable,
      )
    } catch (error) {
      if (error instanceof FormChangeError) {
        return publicResult('rejected', undefined, [{ ...(error.path ? { path: error.path } : {}), message: error.message }])
      }
      throw error
    }
    async function verifyTarget() {
      await options.withSession(sessionId, async (ws, access) => {
        const context = await ws.formEditContext(access)
        if (context.binding.bindingId !== bindingId || context.binding.connectionId !== connectionId ||
            context.instanceId !== prepared.context.instanceId ||
            !jsonEqual(context.binding.descriptor, descriptor)) stale('表单权限、绑定或结构已变化，请重新读取')
        const active = ws.activeFormProposal
        if (!active || active.proposalId !== proposalId || active.bindingId !== bindingId) stale('建议已失效')
        if (decision === 'use-proposal' &&
            (!active.review || active.review.id !== reviewId || active.review.expiresAt <= options.now())) {
          stale('冲突核对已失效')
        }
      })
    }

    async function saveReview(
      current: JSONObject, comparison: { items: ProposalItem[], conflicts: string[] }, extra: string[] = [],
    ): Promise<Extract<ApplyOutcome, { state: 'conflict' }>> {
      const review = {
        id: correlationId('review'),
        current: cloneJson(current),
        expiresAt: options.now() + REVIEW_TTL_MS,
      }
      await options.withSession(sessionId, async (ws, access) => {
        const active = ws.activeFormProposal
        if (!active || active.proposalId !== proposalId || active.bindingId !== bindingId) stale('建议已失效')
        await ws.setFormReview(proposalId, review, access)
      })
      return {
        state: 'conflict',
        proposalId,
        reviewId: review.id,
        items: comparison.items,
        conflicts: [...new Set([...comparison.conflicts, ...extra])],
      }
    }

    const priorFingerprint = requestedApplyId ? requestFingerprints.get(requestKey) : undefined
    let effectivePayload: Record<string, unknown>
    let effectiveFingerprint: string
    if (priorFingerprint) {
      const sameIntent = priorFingerprint.proposalId === proposalId && priorFingerprint.decision === decision &&
        priorFingerprint.reviewId === reviewId &&
        JSON.stringify(priorFingerprint.payload.changes) === JSON.stringify(prepared.proposal.changes)
      if (!sameIntent) return publicResult('rejected', undefined, [{ message: '同一请求编号不能用于不同内容' }])
      // 上一次结果未知：沿用原请求与原 requestId 交给适配器核实，不能按用户后来修改重新计算或换编号重放。
      effectivePayload = priorFingerprint.payload
      effectiveFingerprint = priorFingerprint.fingerprint
    } else {
      const current = await readRemoteValues(sessionId, prepared.context.binding)
      const comparison = compareProposal(original, current, candidate, prepared.proposal.paths)
      if (!decision && comparison.conflicts.length) {
        const outcome = await saveReview(current, comparison)
        if (requestedApplyId) {
          storeReceipt(requestKey, receiptFingerprint, proposalId, decision, reviewId, outcome)
        }
        return outcome
      }

      let expectedCurrent = current
      if (decision === 'use-proposal') {
        const proposal = await options.withSession(sessionId, async (ws, access) => {
          const context = await ws.formEditContext(access)
          if (context.binding.bindingId !== bindingId || context.binding.connectionId !== connectionId ||
              context.instanceId !== prepared.context.instanceId ||
              !jsonEqual(context.binding.descriptor, descriptor)) stale()
          const record = ws.activeFormProposal
          if (!record || record.proposalId !== proposalId || !record.review ||
              record.review.id !== reviewId || record.review.expiresAt <= options.now()) stale('冲突核对已失效')
          return structuredClone(record)
        })
        const reviewed = proposal.review!.current
        const drifted = validateExpected(current, expectedFromCurrent(reviewed, prepared.proposal.paths))
        if (drifted.length) {
          const outcome = await saveReview(current, comparison, drifted)
          if (requestedApplyId) {
            storeReceipt(requestKey, receiptFingerprint, proposalId, decision, reviewId, outcome)
          }
          return outcome
        }
        expectedCurrent = current
      }

      const desiredPaths = diffPaths(original, candidate)
      if (desiredPaths.length) {
        const desired = compareProposal(original, current, candidate, desiredPaths)
        if (!desired.conflicts.length && desired.items.every(item => item.state === 'satisfied')) {
          await options.withSession(sessionId, async (ws, access) => {
            const proposal = ws.activeFormProposal
            if (!proposal || proposal.proposalId !== proposalId) stale('建议已失效')
            await ws.clearFormProposal(proposalId, access)
          })
          const result: ApplyOutcome = { state: 'unchanged' }
          storeReceipt(requestKey, receiptFingerprint, proposalId, decision, reviewId, result)
          outcomes.set(sessionId, { state: 'unchanged', proposalId, paths: desiredPaths, at: options.now() })
          return result
        }
      }

      const requestPayload = {
        bindingId,
        requestId,
        changes: prepared.proposal.changes,
        expected: expectedFromCurrent(expectedCurrent, prepared.proposal.paths),
      }
      effectiveFingerprint = JSON.stringify(requestPayload)
      effectivePayload = requestPayload
      const finalValidation = await validateThroughAdapter(
        sessionId, bindingId, connectionId, prepared.proposal.changes,
      )
      if (!finalValidation.valid) {
        return publicResult('rejected', undefined, publicIssues(finalValidation.issues, descriptor))
      }
      if (finalValidation.effects?.length) {
        let settled = false
        try {
          settled = jsonEqual(applyPatch(candidate, finalValidation.effects), candidate)
        } catch {
          settled = false
        }
        if (!settled) {
          return publicResult('rejected', undefined, [{ message: '字段联动已变化，请重新生成建议' }])
        }
      }
      await verifyTarget()
      requestFingerprints.set(requestKey, {
        fingerprint: effectiveFingerprint, key: requestKey, proposalId, decision, reviewId,
        payload: structuredClone(requestPayload),
      })
      while (requestFingerprints.size > 256) requestFingerprints.delete(requestFingerprints.keys().next().value!)
    }

    await verifyTarget()

    let rawResult: unknown
    try {
      rawResult = await requestRemote(sessionId, bindingId, connectionId, 'apply', effectivePayload, requestId)
    } catch (error) {
      outcomes.set(sessionId, { state: 'uncertain', proposalId, at: options.now() })
      return {
        state: 'rejected',
        uncertain: true,
        issues: [{ message: error instanceof AgenticError ? error.message : '表单更新没有返回确定结果' }],
      }
    }
    const normalized = normalizeApplyResult(rawResult)
    if ((normalized.state === 'applied' || normalized.state === 'conflict') &&
        normalized.paths.some(path => !pathIsReadable(descriptor.readable, path))) {
      return publicResult('rejected', undefined, [{ message: '适配器返回了不可读的路径' }])
    }
    let outcome: ApplyOutcome
    if (normalized.state === 'rejected') {
      outcome = { state: 'rejected', issues: publicIssues(normalized.issues, descriptor) }
    } else if (normalized.state === 'conflict') {
      const refreshed = await readRemoteValues(sessionId, prepared.context.binding)
      const comparison = compareProposal(original, refreshed, candidate, prepared.proposal.paths)
      outcome = await saveReview(refreshed, comparison, normalized.paths)
      outcome = { ...outcome, paths: normalized.paths }
    } else {
      outcome = normalized
    }

    if (outcome.state === 'applied' || outcome.state === 'unchanged' || outcome.state === 'stale') {
      await options.withSession(sessionId, async (ws, access) => {
        const context = await ws.formEditContext(access)
        if (context.binding.bindingId !== bindingId) stale()
        const proposal = ws.activeFormProposal
        if (!proposal || proposal.proposalId !== proposalId) return
        await ws.clearFormProposal(proposalId, access)
      })
    }
    storeReceipt(
      requestKey, priorFingerprint?.fingerprint ?? effectiveFingerprint,
      proposalId, decision, reviewId, outcome,
    )
    outcomes.set(sessionId, {
      state: outcome.state,
      proposalId,
      ...(outcome.state === 'applied' ? { paths: outcome.paths } : {}),
      at: options.now(),
    })
    return outcome
  }

  async function dismiss(sessionId: string, body: FormHttpBody) {
    const proposalId = requireString(body.proposalId, 'proposalId')
    const bindingId = requireString(body.bindingId, 'bindingId')
    await options.withSession(sessionId, async (ws, access) => {
      const context = await ws.formEditContext(access)
      if (context.binding.bindingId !== bindingId) stale()
      const proposal = ws.activeFormProposal
      if (!proposal || proposal.proposalId !== proposalId) stale('建议已失效')
      await ws.clearFormProposal(proposalId, access)
    })
    outcomes.set(sessionId, { state: 'dismissed', proposalId, at: options.now() })
    return { state: 'dismissed' as const, proposalId }
  }

  function handleResponse(body: FormHttpBody) {
    const requestId = requireString(body.requestId, 'requestId')
    const item = pending.get(requestId)
    if (!item) return { ignored: true }
    const sessionId = requireString(body.sessionId, 'sessionId')
    if (item.sessionId !== sessionId || item.bindingId !== body.bindingId || item.connectionId !== body.connectionId) {
      throw new AgenticError(403, CODES.formRejected, '表单回执与请求不匹配')
    }
    const ok = body.ok !== false
    settlePending(requestId, ok, body.result, typeof body.error === 'string' ? body.error : undefined)
    return { accepted: true }
  }

  function clearSession(sessionId: string) {
    explicitReferences.delete(sessionId)
    sessionBindings.delete(sessionId)
    outcomes.delete(sessionId)
    for (const [id, snapshot] of snapshots) {
      if (snapshot.sessionId === sessionId) snapshots.delete(id)
    }
    for (const [key, snapshotId] of contextReads) {
      if (snapshots.get(snapshotId)?.sessionId === sessionId || key.startsWith(sessionId + '\u0000')) {
        contextReads.delete(key)
      }
    }
    for (const key of requestFingerprints.keys()) {
      if (key.startsWith(sessionId + '\u0000')) requestFingerprints.delete(key)
    }
    for (const key of applyReceipts.keys()) {
      if (key.startsWith(sessionId + '\u0000')) applyReceipts.delete(key)
    }
    for (const key of applyFlights.keys()) {
      if (key.startsWith(sessionId + '\u0000')) applyFlights.delete(key)
    }
    for (const [id, item] of pending) {
      if (item.sessionId !== sessionId) continue
      clearTimeout(item.timer)
      pending.delete(id)
      item.reject(new AgenticError(409, CODES.staleWorkspace, '表单实例已变化'))
    }
  }

  function clearBinding(sessionId: string, bindingId: string) {
    for (const [id, snapshot] of snapshots) {
      if (snapshot.sessionId === sessionId && snapshot.bindingId === bindingId) snapshots.delete(id)
    }
    for (const [key, snapshotId] of contextReads) {
      if (key.startsWith(sessionId + '\u0000') && !snapshots.has(snapshotId)) contextReads.delete(key)
    }
    const reference = explicitReferences.get(sessionId)
    if (reference?.bindingId === bindingId) explicitReferences.delete(sessionId)
    const sessionBinding = sessionBindings.get(sessionId)
    if (sessionBinding?.bindingId === bindingId) sessionBindings.delete(sessionId)
    outcomes.delete(sessionId)
    for (const [id, item] of pending) {
      if (item.sessionId !== sessionId || item.bindingId !== bindingId) continue
      clearTimeout(item.timer)
      pending.delete(id)
      item.reject(new AgenticError(409, CODES.staleWorkspace, '表单绑定已变化'))
    }
    const bindingPrefix = sessionId + '\u0000' + bindingId + '\u0000'
    for (const key of requestFingerprints.keys()) {
      if (key.startsWith(bindingPrefix)) requestFingerprints.delete(key)
    }
    for (const key of applyReceipts.keys()) {
      if (key.startsWith(bindingPrefix)) applyReceipts.delete(key)
    }
    for (const key of applyFlights.keys()) {
      if (key.startsWith(bindingPrefix)) applyFlights.delete(key)
    }
  }

  function close() {
    for (const [id, item] of pending) {
      clearTimeout(item.timer)
      pending.delete(id)
      item.reject(new AgenticError(503, CODES.formUnavailable, '运行时已关闭'))
    }
    snapshots.clear()
    contextReads.clear()
    explicitReferences.clear()
    sessionBindings.clear()
    requestFingerprints.clear()
    applyReceipts.clear()
    applyFlights.clear()
    outcomes.clear()
  }

  return {
    getValues, readRawValues, capture, consumeExplicitReference, promptSection, propose, apply, dismiss,
    handleResponse, onDisconnected, clearSession, close,
    bind: async (sessionId: string, body: FormHttpBody) => {
      const bindingId = requireString(body.bindingId, 'bindingId')
      const connectionId = requireString(body.connectionId, 'connectionId')
      const surface = requireString(body.surface, 'surface')
      const instanceId = requireString(body.instanceId, 'instanceId')
      const descriptor = parseDescriptor(body.descriptor)
      const result = await options.withSession(sessionId, async (ws, access) => {
        if (!options.hasConnection(sessionId, connectionId)) offline('当前表单页面未连接')
        const target = await ws.formBindingTarget(access)
        if (target.instanceId !== instanceId) stale('表单实例已变化，请重新打开')
        if (target.form.id !== surface) throw new AgenticError(409, CODES.staleWorkspace, '当前表单与绑定目标不一致')
        const previous = ws.activeFormBinding
        const bound = await ws.bindForm({ bindingId, connectionId, descriptor }, access)
        return { bound, previous }
      })
      const priorSession = sessionBindings.get(sessionId)
      const instanceChanged = (result.previous && result.previous.instanceId !== result.bound.instanceId) ||
        (priorSession !== undefined && priorSession.instanceId !== result.bound.instanceId)
      if (instanceChanged) {
        clearSession(sessionId)
      } else {
        if (result.previous && result.previous.bindingId !== bindingId) clearBinding(sessionId, result.previous.bindingId)
        if (priorSession && priorSession.bindingId !== bindingId) clearBinding(sessionId, priorSession.bindingId)
      }
      sessionBindings.set(sessionId, { bindingId, instanceId: result.bound.instanceId })
      return result.bound
    },
    unbind: async (sessionId: string, body: FormHttpBody) => {
      const bindingId = requireString(body.bindingId, 'bindingId')
      const connectionId = requireString(body.connectionId, 'connectionId')
      const removed = await options.withSession(sessionId, async (ws, access) =>
        ws.unbindForm({ bindingId, connectionId }, access))
      if (removed) {
        clearBinding(sessionId, bindingId)
      }
      return { removed }
    },
  }

  function requireString(value: unknown, name: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new AgenticError(400, CODES.badRequest, '缺少 ' + name)
    return value.trim()
  }

  function parseDescriptor(value: unknown): FormDescriptor {
    if (!isPlainObject(value) || typeof value.id !== 'string' || !value.id.trim()) {
      throw new AgenticError(400, CODES.badRequest, '表单描述不完整')
    }
    // 浏览器只用来核对表单类型；真实权限、Schema 与依赖始终由服务端按当前策略重算。
    return {
      id: value.id.trim(),
      title: typeof value.title === 'string' ? value.title : '',
      schema: {},
      readable: [],
      suggestible: [],
    }
  }
}

export type FormCollaboration = ReturnType<typeof createFormCollaboration>

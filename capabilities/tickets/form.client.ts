/** 工单编辑适配器：只依赖共享表单核心，供组件和测试共同使用。 */
import type { AgenticFormAdapter, ApplyRequest, ApplyResult, FormEvent, JSONObject, ValidationResult } from '../../src/form/types.ts'
import type { FieldSpec } from '../../src/registry.ts'
import {
  applyPatch, assertChangesAllowed, assertSchemaAllowed, cloneJson, descriptorFor,
  diffPaths, FormChangeError, normalizeFormChanges, validateExpected, watchedPaths,
} from '../../src/form/core.ts'
import type { FormChanges, Path } from '../../src/form/types.ts'

export const ticketFormFields: FieldSpec[] = [
  { name: 'note', type: 'string', description: '办理备注', maxLength: 500 },
  { name: 'decision', type: 'string', description: '分诊结果', enum: ['accepted', 'rejected'] },
]

export const TICKET_DESCRIPTOR = descriptorFor({
  id: 'ticket.detail',
  title: '工单办理',
  fields: ticketFormFields,
  readable: ['/note', '/decision'],
  suggestible: ['/note'],
  dependencies: { '/note': [] },
})

export type TicketEditorStore = {
  note: string
  decision: string
  listeners: Set<(event: FormEvent) => void>
  applied: Map<string, { fingerprint: string, result: ApplyResult }>
}

export function createTicketEditorStore(initial: { note?: string, decision?: string } = {}): TicketEditorStore {
  return {
    note: initial.note ?? '',
    decision: initial.decision ?? '',
    listeners: new Set(),
    applied: new Map(),
  }
}

export function ticketValuesOf(store: TicketEditorStore): JSONObject {
  const result: JSONObject = { note: store.note }
  if (store.decision) result.decision = store.decision
  return cloneJson(result)
}

export function ticketFieldsOf(store: TicketEditorStore, actionWritable?: readonly string[]): Record<string, string> {
  const values: Record<string, string> = { note: store.note, decision: store.decision }
  return Object.fromEntries(Object.entries(values).filter(([name, value]) =>
    (!actionWritable || actionWritable.includes(name)) && value.trim()))
}

function reportIssue(error: unknown): ValidationResult {
  if (error instanceof FormChangeError) {
    return { valid: false, issues: [{ ...(error.path ? { path: error.path } : {}), message: error.message }] }
  }
  return { valid: false, issues: [{ message: error instanceof Error ? error.message : '字段不合法' }] }
}

function remember(store: TicketEditorStore, key: string, fingerprint: string, result: ApplyResult) {
  store.applied.set(key, { fingerprint, result: structuredClone(result) })
  while (store.applied.size > 128) store.applied.delete(store.applied.keys().next().value!)
}

export function createTicketFormAdapter(
  store: TicketEditorStore,
  options: {
    notify?: (paths: Path[], source: 'user' | 'proposal') => void
    setNote?: (value: string) => void
    bindingId: () => string | undefined
  },
): AgenticFormAdapter {
  return {
    describe: () => structuredClone(TICKET_DESCRIPTOR),
    async getValues() {
      return ticketValuesOf(store)
    },
    async validate(changes: FormChanges): Promise<ValidationResult> {
      try {
        const ops = normalizeFormChanges(changes)
        const current = ticketValuesOf(store)
        const candidate = applyPatch(current, ops)
        assertChangesAllowed(ops, TICKET_DESCRIPTOR, ticketFormFields, current, candidate)
        assertSchemaAllowed(ops, ticketFormFields, current, candidate, TICKET_DESCRIPTOR.readable)
        return { valid: true }
      } catch (error) {
        return reportIssue(error)
      }
    },
    async applyChanges(request: ApplyRequest): Promise<ApplyResult> {
      const expectedBinding = options.bindingId()
      if (expectedBinding && request.bindingId !== expectedBinding) return { state: 'stale' }
      const key = request.bindingId + '\u0000' + request.requestId
      const fingerprint = JSON.stringify([request.changes, request.expected])
      const prior = store.applied.get(key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          return { state: 'rejected', issues: [{ message: '同一请求编号不能用于不同内容' }] }
        }
        return structuredClone(prior.result)
      }
      let ops
      let current: JSONObject
      let candidate: JSONObject
      try {
        ops = normalizeFormChanges(request.changes)
        current = ticketValuesOf(store)
        candidate = applyPatch(current, ops)
        assertChangesAllowed(ops, TICKET_DESCRIPTOR, ticketFormFields, current, candidate)
        assertSchemaAllowed(ops, ticketFormFields, current, candidate, TICKET_DESCRIPTOR.readable)
      } catch (error) {
        const checked = reportIssue(error)
        return { state: 'rejected', issues: checked.valid ? [] : checked.issues }
      }
      const watched = watchedPaths(ops, current, candidate, TICKET_DESCRIPTOR)
      const expectedPaths = new Set(request.expected.map(item => item.path))
      if (watched.some(path => !expectedPaths.has(path))) {
        return { state: 'rejected', issues: [{ message: '缺少必要的预期值' }] }
      }
      const conflicts = validateExpected(current, request.expected)
      if (conflicts.length) return { state: 'conflict', paths: conflicts }
      const changed = diffPaths(current, candidate)
      if (!changed.length) {
        const result: ApplyResult = { state: 'unchanged' }
        remember(store, key, fingerprint, result)
        return structuredClone(result)
      }
      const nextNote = typeof candidate.note === 'string' ? candidate.note : ''
      // 核对与写入之间没有 await：这次同步更新就是同一份表单状态上的原子操作。
      store.note = nextNote
      options.setNote?.(nextNote)
      const result: ApplyResult = { state: 'applied', paths: changed }
      remember(store, key, fingerprint, result)
      options.notify?.(changed, 'proposal')
      return structuredClone(result)
    },
  }
}

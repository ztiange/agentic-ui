import type {
  AgenticFormAdapter, ApplyRequest, ApplyResult, FormChanges, FormDescriptor,
  JSONObject, Path, ValidationResult,
} from '@agentic-ui/sdk/client'

export const FOLLOWUP_DESCRIPTOR: FormDescriptor = {
  id: 'followup.detail',
  title: '工单回访',
  schema: {
    type: 'object',
    properties: {
      note: { type: 'string', title: '回访备注', maxLength: 500 },
    },
    additionalProperties: false,
  },
  readable: ['/note'],
  suggestible: ['/note'],
  dependencies: { '/note': [] },
}

function changedNote(current: string, changes: FormChanges): { ok: true, value: string } | { ok: false, message: string } {
  const ops = Array.isArray(changes)
    ? changes
    : Object.entries(changes).map(([key, value]) => ({ op: 'add' as const, path: '/' + key, value }))
  if (!ops.length) return { ok: false, message: '没有需要修改的回访备注' }
  let value = current
  for (const op of ops) {
    if (!op || typeof op !== 'object' || typeof op.path !== 'string') {
      return { ok: false, message: '修改格式不合法' }
    }
    if (op.path !== '/note') return { ok: false, message: '当前表单只允许修改回访备注' }
    if (op.op === 'remove') return { ok: false, message: '回访备注不能删除，请改为空字符串' }
    if (op.op !== 'add' && op.op !== 'replace') return { ok: false, message: '不支持的修改操作' }
    if (typeof op.value !== 'string') return { ok: false, message: '回访备注必须是文字' }
    if (op.value.length > 500) return { ok: false, message: '回访备注不能超过 500 字' }
    value = op.value
  }
  return { ok: true, value }
}

export function createFollowupFormAdapter(options: {
  getValue(): string
  setValue(value: string): void
  bindingId(): string | undefined
  notify?: (paths: Path[], source: 'user' | 'proposal') => void
}): AgenticFormAdapter {
  const applied = new Map<string, { fingerprint: string, result: ApplyResult }>()
  return {
    describe: () => structuredClone(FOLLOWUP_DESCRIPTOR),
    async getValues(): Promise<JSONObject> {
      return { note: options.getValue() }
    },
    async validate(changes: FormChanges): Promise<ValidationResult> {
      const next = changedNote(options.getValue(), changes)
      return next.ok
        ? { valid: true }
        : { valid: false, issues: [{ path: '/note', message: next.message }] }
    },
    async applyChanges(request: ApplyRequest): Promise<ApplyResult> {
      const bindingId = options.bindingId()
      if (bindingId && request.bindingId !== bindingId) return { state: 'stale' }
      const key = request.bindingId + '\u0000' + request.requestId
      const fingerprint = JSON.stringify([request.changes, request.expected])
      const prior = applied.get(key)
      if (prior) {
        return prior.fingerprint === fingerprint
          ? structuredClone(prior.result)
          : { state: 'rejected', issues: [{ message: '同一请求编号不能用于不同内容' }] }
      }
      const next = changedNote(options.getValue(), request.changes)
      if (!next.ok) return { state: 'rejected', issues: [{ message: next.message }] }
      const expected = request.expected.find(item => item.path === '/note')
      if (!expected) return { state: 'rejected', issues: [{ message: '缺少回访备注的预期值' }] }
      const current = options.getValue()
      if (next.value !== current && (!expected.exists || expected.value !== current)) {
        return { state: 'conflict', paths: ['/note'] }
      }
      const result: ApplyResult = next.value === current
        ? { state: 'unchanged' }
        : { state: 'applied', paths: ['/note'] }
      if (next.value !== current) options.setValue(next.value)
      applied.set(key, { fingerprint, result: structuredClone(result) })
      while (applied.size > 128) applied.delete(applied.keys().next().value!)
      if (next.value !== current) options.notify?.(['/note'], 'proposal')
      return structuredClone(result)
    },
  }
}

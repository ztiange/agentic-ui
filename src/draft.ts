/**
 * 草稿与材料的清洗：按登记的字段声明，把模型或界面给的内容收成白名单里的形状。
 *
 * 两种语义分开，因为它们对「不合法」的处理相反：
 *
 * - `partial`（提案 / 导航预填）：只保留声明过的键；空白项不出现；超长截断；格式不合法**丢弃这一项**，
 *   不因为一个字段把整份建议挡在门外。提案必须给全的字段由 `draft.required` 声明，缺了或给错了才拒绝。
 * - `whole`（整单提交）：必填缺一不可，格式不合法直接拒绝 —— 落库的材料不允许悄悄少一项。
 *
 * 声明外的键一律丢弃：模型与浏览器都不能替某个类型发明字段。
 */
import { AgenticError, CODES } from './protocol.ts'

export type FieldSpec = import('./registry.ts').FieldSpec

export type CleanMode = 'partial'|'whole'


export type CleanResult = { present: true, value: unknown } | { present: false, reason: 'absent' } | { present: false, reason: 'invalid', detail: string }


/**
 * 清洗一份草稿或材料。
 * @param fields 登记的字段声明
 * @param raw 原始内容
 * @param mode `partial`（提案）或 `whole`（整单）
 * @param [options] `partial` 语义下必须给全的字段名
 */
export function cleanDraft(fields: FieldSpec[], raw: unknown, mode: CleanMode, options: { required?: string[] } = {}): Record<string, unknown> {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ?  (raw as Record<string, unknown>)
    : null
  if (source === null && mode === 'whole') {
    throw new AgenticError(400, CODES.badDraft, '材料必须是一个对象')
  }

  const clean: Record<string, unknown> = {}
  const invalidRequired: string[] = []
  for (const field of fields) {
    const result = cleanValue(field, source === null ? undefined : source[field.name], mode)
    if (result.present) {
      clean[field.name] = result.value
      continue
    }
    if (result.reason === 'invalid' && mode === 'whole') {
      throw new AgenticError(400, CODES.badMaterial, `${field.name} ${result.detail}`)
    }
    if (field.required === true && mode === 'whole') {
      throw new AgenticError(400, CODES.badMaterial, `${field.name} 必填`)
    }
  }

  if (mode === 'partial') {
    for (const name of options.required ?? []) {
      if (Object.prototype.hasOwnProperty.call(clean, name)) continue
      const field = fields.find((item) => item.name === name)
      const declared = field !== undefined
      const invalid = declared && source !== null && source[name] !== undefined && source[name] !== null
      invalidRequired.push(invalid ? `${name} 不合法` : `${name} 没给`)
    }
    if (invalidRequired.length > 0) {
      throw new AgenticError(400, CODES.badDraft, `草稿缺必填字段：${invalidRequired.join('、')}`)
    }
  }
  return clean
}

/**
 * 清洗一个值。
 */
export function cleanValue(field: FieldSpec, value: unknown, mode: CleanMode): CleanResult {
  if (value === null && field.nullable) return { present: true, value: null }
  if (value === undefined || value === null) return { present: false, reason: 'absent' }
  switch (field.type) {
    case 'string': {
      if (typeof value !== 'string') return invalid('必须是字符串')
      const text = field.trim === false ? value : value.trim()
      if (text === '') return { present: false, reason: 'absent' }
      if (field.enum !== undefined && !field.enum.includes(text)) {
        return invalid(`只能是 ${field.enum.join(' / ')}`)
      }
      if (field.pattern !== undefined && !new RegExp(field.pattern).test(text)) {
        return invalid(`不满足格式 ${field.pattern}`)
      }
      if (field.maxLength !== undefined && text.length > field.maxLength) {
        // 草稿只是建议：截断，不因为长度把人挡在门外；整单材料则不允许超长
        if (mode === 'whole') return invalid(`超过 ${field.maxLength} 个字符`)
        return { present: true, value: text.slice(0, field.maxLength) }
      }
      return { present: true, value: text }
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return invalid(field.type === 'number' ? '必须是有限数字' : '必须是整数')
      if (field.type === 'integer' && !Number.isSafeInteger(value)) return invalid('必须是整数')
      if (field.minimum !== undefined && value < field.minimum) return invalid(`不能小于 ${field.minimum}`)
      if (field.maximum !== undefined && value > field.maximum) return invalid(`不能大于 ${field.maximum}`)
      if (field.enum !== undefined && !field.enum.includes(value)) {
        return invalid(`只能是 ${field.enum.join(' / ')}`)
      }
      return { present: true, value }
    }
    case 'boolean': {
      if (typeof value !== 'boolean') return invalid('必须是布尔值')
      return { present: true, value }
    }
    case 'array': {
      if (!Array.isArray(value)) return invalid('必须是数组')
      if (field.items === undefined) return invalid('登记缺少 items')
      const items: unknown[] = []
      for (const [index, entry] of value.entries()) {
        const result = cleanValue(field.items, entry, mode)
        if (result.present) {
          items.push(result.value)
          continue
        }
        if (result.reason === 'invalid' && mode === 'whole') {
          return invalid(`第 ${index + 1} 项${result.detail}`)
        }
        // partial：丢弃这一项；absent 也丢弃（空串没有意义）
      }
      return { present: true, value: items }
    }
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return invalid('必须是对象')
      if (field.fields === undefined) return invalid('登记缺少 fields')
      if (mode === 'whole') {
        return { present: true, value: cleanDraft(field.fields, value, 'whole') }
      }
      const nested = cleanDraft(field.fields, value, 'partial')
      // partial：子对象清洗后为空就当没给，避免推一个空壳过去
      return Object.keys(nested).length === 0 ? { present: false, reason: 'absent' } : { present: true, value: nested }
    }
    default:
      return invalid('登记的字段类型未知')
  }
}

function invalid(detail: string): CleanResult {
  return { present: false, reason: 'invalid', detail }
}

/**
 * 一组字段声明里的字段名（host 校验与测试用）。
 */
export function draftFieldNames(fields: FieldSpec[]): string[] {
  return fields.map((field) => field.name)
}

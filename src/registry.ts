import { AgenticError } from './protocol.ts'

export type FieldType = 'string'|'integer'|'number'|'boolean'|'array'|'object'

/**
 * 字段声明的附属项按类型解释：
 * - `required` 只在整单语义（`cleanDraft(..., 'whole')`）下强制；草稿的必填写在 `draft.required`。
 * - `enum` / `maxLength` / `pattern` 只适用于 string 与 integer（`maxLength`、`pattern` 仅 string）。
 * - `items` 仅 array；`fields` 仅 object，且同样按白名单清洗。
 */
export type FieldSpec = { name: string, type: FieldType, description: string, nullable?: boolean, trim?: boolean, required?: boolean, enum?: (string|number)[], maxLength?: number, minimum?: number, maximum?: number, default?: string | number | boolean, pattern?: string, minItems?: number, maxItems?: number, items?: FieldSpec, fields?: FieldSpec[], }

const FIELD_TYPES =  ((['string', 'integer', 'number', 'boolean', 'array', 'object']) as const)
const FIELD_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/
/** 选中上限的硬顶：prompt 段按条展开，声明得再大也不能无限。 */
export const SELECTION_MAX = 50
/** 没声明 `max` 时的默认上限。 */
export const DEFAULT_SELECTION_MAX = 20

/**
 * 校验一组字段声明：字段名合法且不重复，类型与附属声明自洽。
 * @param where 出错时说明是哪一组
 */
export function validateFieldList(fields: unknown, where: string): FieldSpec[] {
  if (!Array.isArray(fields)) {
    throw new AgenticError(500, 'bad-registry', `${where} 必须是数组`)
  }
  const names: Set<string> = new Set()
  for (const field of fields) {
    validateFieldSpec(field, where)
    const name =  (field as FieldSpec).name
    if (names.has(name)) throw new AgenticError(500, 'bad-registry', `${where} 里的字段名重复：${name}`)
    names.add(name)
  }
  return  (fields as FieldSpec[])
}

/**
 * 校验一个字段声明。
 */
export function validateFieldSpec(field: unknown, where: string): void {
  if (field === null || typeof field !== 'object' || Array.isArray(field)) {
    throw new AgenticError(500, 'bad-registry', `${where} 里的字段必须是对象`)
  }
  const spec =  (field as Record<string, unknown>)
  const name = typeof spec.name === 'string' ? spec.name : ''
  if (!FIELD_NAME_RE.test(name)) {
    throw new AgenticError(500, 'bad-registry', `${where} 里的字段名不合法：${String(spec.name)}`)
  }
  const at = `${where} 的字段 ${name}`
  if (typeof spec.description !== 'string' || spec.description.trim() === '') {
    throw new AgenticError(500, 'bad-registry', `${at} 必须有 description`)
  }
  if (!FIELD_TYPES.includes( (spec.type as FieldType))) {
    throw new AgenticError(500, 'bad-registry', `${at} 的 type 必须是 ${FIELD_TYPES.join(' / ')}`)
  }
  if (spec.nullable !== undefined && typeof spec.nullable !== 'boolean') {
    throw new AgenticError(500, 'bad-registry', `${at} 的 nullable 必须是布尔值`)
  }
  if (spec.trim !== undefined && (spec.type !== 'string' || typeof spec.trim !== 'boolean')) {
    throw new AgenticError(500, 'bad-registry', `${at} 的 trim 只适用于字符串且必须是布尔值`)
  }
  if (spec.enum !== undefined) {
    if (!Array.isArray(spec.enum) || spec.enum.length === 0) {
      throw new AgenticError(500, 'bad-registry', `${at} 的 enum 必须是非空数组`)
    }
    if (spec.enum.some((entry) => typeof entry !== 'string' && typeof entry !== 'number')) {
      throw new AgenticError(500, 'bad-registry', `${at} 的 enum 只能是字符串或数字`)
    }
  }
  const { minimum, maximum } = spec
  if (minimum !== undefined || maximum !== undefined) {
    const valid = spec.type === 'number' ? Number.isFinite : Number.isSafeInteger
    if ((spec.type !== 'integer' && spec.type !== 'number') || [minimum, maximum].some(n => n !== undefined && !valid(n)) ||
        (typeof minimum === 'number' && typeof maximum === 'number' && minimum > maximum)) {
      throw new AgenticError(500, 'bad-registry', `${at} 的整数范围不合法`)
    }
  }
  if (spec.maxLength !== undefined) {
    const maxLength = spec.maxLength
    if (spec.type !== 'string' || typeof maxLength !== 'number' || !Number.isSafeInteger(maxLength) || maxLength <= 0) {
      throw new AgenticError(500, 'bad-registry', `${at} 的 maxLength 只适用于 string，且必须是正整数`)
    }
  }
  if (spec.pattern !== undefined) {
    const pattern = spec.pattern
    if (spec.type !== 'string' || typeof pattern !== 'string') {
      throw new AgenticError(500, 'bad-registry', `${at} 的 pattern 只适用于 string`)
    }
    try {
      new RegExp(pattern)
    } catch {
      throw new AgenticError(500, 'bad-registry', `${at} 的 pattern 不是合法正则：${pattern}`)
    }
  }
  if (spec.minItems !== undefined || spec.maxItems !== undefined) {
    const { minItems: min, maxItems: max } = spec
    if (spec.type !== 'array' || typeof min !== 'number' || typeof max !== 'number' ||
        !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || max < min) {
      throw new AgenticError(500, 'bad-registry', `${at} 的数组长度范围不合法`)
    }
  }
  if (spec.type === 'array') {
    if (spec.items === undefined) throw new AgenticError(500, 'bad-registry', `${at} 是 array，必须声明 items`)
    validateFieldSpec(spec.items, `${at} 的 items`)
  } else if (spec.items !== undefined) {
    throw new AgenticError(500, 'bad-registry', `${at} 不是 array，不该有 items`)
  }
  if (spec.type === 'object') {
    if (!Array.isArray(spec.fields) || spec.fields.length === 0) {
      throw new AgenticError(500, 'bad-registry', `${at} 是 object，必须声明非空 fields`)
    }
    validateFieldList(spec.fields, `${at} 的 fields`)
  } else if (spec.fields !== undefined) {
    throw new AgenticError(500, 'bad-registry', `${at} 不是 object，不该有 fields`)
  }
}

/**
 * 字段声明 → JSON Schema 片段（模型工具入参用）。
 */
export function jsonSchemaOf(field: FieldSpec): Record<string, unknown> {
  const schema: Record<string, unknown> = { type: field.type === 'integer' ? 'integer' : field.type, description: field.description }
  if (field.nullable) schema.type = [field.type, 'null']
  if (field.minimum !== undefined) schema.minimum = field.minimum
  if (field.maximum !== undefined) schema.maximum = field.maximum
  if (field.minItems !== undefined) schema.minItems = field.minItems
  if (field.maxItems !== undefined) schema.maxItems = field.maxItems
  if (field.default !== undefined) schema.default = field.default
  if (field.enum !== undefined) schema.enum = field.enum
  if (field.maxLength !== undefined) schema.maxLength = field.maxLength
  if (field.pattern !== undefined) schema.pattern = field.pattern
  if (field.type === 'array' && field.items !== undefined) schema.items = jsonSchemaOf(field.items)
  if (field.type === 'object' && field.fields !== undefined) {
    const properties: Record<string, unknown> = {}
    const required: string[] = []
    for (const child of field.fields) {
      properties[child.name] = jsonSchemaOf(child)
      if (child.required === true) required.push(child.name)
    }
    schema.properties = properties
    schema.additionalProperties = false
    if (required.length > 0) schema.required = required
  }
  return schema
}

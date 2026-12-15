/** Pure JSON Pointer, JSON Patch, permission and conflict logic shared by hosts and runtimes. */
import type { FieldSpec } from '../registry.ts'
import type {
  ApplyResult, ExpectedValue, FormChanges, FormDescriptor, Issue, JSONObject, JSONValue,
  PatchOp, Path, ProposalItem, ProposalState, ValidationResult,
} from './types.ts'

export class FormChangeError extends Error {
  path?: Path
  constructor(message: string, path?: Path) {
    super(message)
    this.name = 'FormChangeError'
    this.path = path
  }
}

export type Pointer = readonly string[]
export type ValueAtPath = { exists: true, value: JSONValue } | { exists: false }

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isJSONValue(value: unknown): value is JSONValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJSONValue)
  if (isPlainObject(value)) return Object.values(value).every(isJSONValue)
  return false
}

export function cloneJson<T extends JSONValue>(value: T): T {
  if (Array.isArray(value)) return value.map(item => cloneJson(item)) as T
  if (isPlainObject(value)) {
    const result: Record<string, JSONValue> = {}
    for (const [key, item] of Object.entries(value)) defineValue(result, key, cloneJson(item as JSONValue))
    return result as T
  }
  return value
}

export function jsonEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => jsonEqual(item, right[index]))
  }
  if (!isPlainObject(left) || !isPlainObject(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(key => Object.prototype.hasOwnProperty.call(right, key) && jsonEqual(left[key], right[key]))
}

export function escapePointerSegment(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1')
}

export function pointerOf(segments: readonly (string | number)[]): Path {
  return segments.length ? '/' + segments.map(segment => escapePointerSegment(String(segment))).join('/') : ''
}

export function parsePointer(path: Path): Pointer {
  if (path === '') return []
  if (typeof path !== 'string' || !path.startsWith('/')) throw new FormChangeError('JSON Pointer 必须以 / 开头')
  const segments = path.slice(1).split('/')
  return segments.map(segment => {
    if (/~(?!0|1)/.test(segment)) throw new FormChangeError('JSON Pointer 含无效转义')
    return segment.replaceAll('~1', '/').replaceAll('~0', '~')
  })
}

export function isRootPath(path: Path): boolean {
  return path === ''
}

export function pathMatches(grant: Path, candidate: Path, wildcard = true): boolean {
  let left: Pointer
  let right: Pointer
  try {
    left = parsePointer(grant)
    right = parsePointer(candidate)
  } catch {
    return false
  }
  if (left.length > right.length) return false
  return left.every((segment, index) => segment === '*' && wildcard ? true : segment === right[index])
}

export function pathIsCovered(grants: readonly Path[], candidate: Path): boolean {
  return grants.some(grant => grant === '' || pathMatches(grant, candidate, true))
}

/** 路径本身受权，或属于受权路径的祖先容器（如数组增删返回 /items）。 */
export function pathIsReadable(grants: readonly Path[], candidate: Path): boolean {
  if (pathIsCovered(grants, candidate)) return true
  try {
    const segments = parsePointer(candidate)
    return grants.some(grant => {
      const allowed = parsePointer(grant)
      return allowed.length > segments.length &&
        segments.every((segment, index) => allowed[index] === '*' || allowed[index] === segment)
    })
  } catch {
    return false
  }
}

export function pathKeyOf(path: Path): string {
  return JSON.stringify(parsePointer(path))
}

export function pointerStartsWith(path: Path, prefix: Path): boolean {
  return pointerPrefixMatch(parsePointer(prefix), parsePointer(path))
}

export function getAtPath(value: unknown, path: Path): ValueAtPath {
  return getAtSegments(value, parsePointer(path))
}

export function getAtSegments(value: unknown, segments: Pointer): ValueAtPath {
  let cursor = value
  for (const segment of segments) {
    if (Array.isArray(cursor)) {
      if (!/^(0|[1-9][0-9]*)$/.test(segment)) return { exists: false }
      const index = Number(segment)
      if (index >= cursor.length) return { exists: false }
      cursor = cursor[index]
      continue
    }
    if (isPlainObject(cursor) && Object.prototype.hasOwnProperty.call(cursor, segment)) {
      cursor = cursor[segment]
      continue
    }
    return { exists: false }
  }
  return { exists: true, value: cloneJson(cursor as JSONValue) }
}

export function expectedAt(value: unknown, path: Path): ExpectedValue {
  const found = getAtPath(value, path)
  return found.exists
    ? { path, exists: true, value: found.value }
    : { path, exists: false }
}

function defineValue(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value, enumerable: true, configurable: true, writable: true,
  })
}

function arrayIndex(segment: string, length: number, allowEnd: boolean): number {
  if (!/^(0|[1-9][0-9]*)$/.test(segment)) throw new FormChangeError('数组下标无效', pointerOf([segment]))
  const index = Number(segment)
  if (!Number.isSafeInteger(index) || index > length - (allowEnd ? 0 : 1)) {
    throw new FormChangeError('数组下标越界', pointerOf([segment]))
  }
  return index
}

export function normalizeFormChanges(raw: unknown): PatchOp[] {
  if (Array.isArray(raw)) {
    if (!raw.length) throw new FormChangeError('变更不能为空')
    return raw.map((item, index) => {
      if (!isPlainObject(item)) throw new FormChangeError(`第 ${index + 1} 条变更必须是对象`)
      const op = item.op
      const path = item.path
      if (op !== 'add' && op !== 'replace' && op !== 'remove') {
        throw new FormChangeError('只支持 add / replace / remove', typeof path === 'string' ? path : undefined)
      }
      if (typeof path !== 'string' || path === '') throw new FormChangeError('变更必须指向具体字段')
      parsePointer(path)
      const keys = Object.keys(item)
      if (keys.some(key => !['op', 'path', 'value'].includes(key))) {
        throw new FormChangeError('变更包含未知属性', path)
      }
      if (op === 'remove') {
        if (Object.prototype.hasOwnProperty.call(item, 'value')) throw new FormChangeError('remove 不能携带 value', path)
        return { op, path }
      }
      if (!Object.prototype.hasOwnProperty.call(item, 'value') || !isJSONValue(item.value)) {
        throw new FormChangeError(op + ' 需要合法 JSON value', path)
      }
      return { op, path, value: cloneJson(item.value as JSONValue) }
    })
  }
  if (!isPlainObject(raw)) throw new FormChangeError('变更必须是字段对象或 JSON Patch 数组')
  const keys = Object.keys(raw)
  if (!keys.length) throw new FormChangeError('变更不能为空')
  return keys.map(key => {
    if (!isJSONValue(raw[key])) throw new FormChangeError('字段值必须是合法 JSON', '/' + escapePointerSegment(key))
    return { op: 'add', path: '/' + escapePointerSegment(key), value: cloneJson(raw[key] as JSONValue) }
  })
}

export function applyPatch(base: JSONObject, raw: FormChanges | PatchOp[]): JSONObject {
  const ops = normalizeFormChanges(raw)
  const result = cloneJson(base) as JSONObject
  for (const op of ops) applyOne(result, op)
  return result
}

function applyOne(root: JSONObject, op: PatchOp): void {
  const segments = parsePointer(op.path)
  if (!segments.length) throw new FormChangeError('不能替换根节点')
  let parent: unknown = root
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    if (Array.isArray(parent)) {
      const at = arrayIndex(segment, parent.length, false)
      parent = parent[at]
    } else if (isPlainObject(parent)) {
      if (!Object.prototype.hasOwnProperty.call(parent, segment)) {
        throw new FormChangeError('目标父路径不存在', pointerOf(segments.slice(0, index + 1)))
      }
      parent = parent[segment]
    } else {
      throw new FormChangeError('目标父节点不是对象或数组', pointerOf(segments.slice(0, index)))
    }
  }
  const last = segments[segments.length - 1]
  if (Array.isArray(parent)) {
    if (op.op === 'add') {
      const at = last === '-' ? parent.length : arrayIndex(last, parent.length, true)
      parent.splice(at, 0, cloneJson(op.value))
      return
    }
    if (last === '-') throw new FormChangeError('replace / remove 不能使用 -', op.path)
    const at = arrayIndex(last, parent.length, false)
    if (op.op === 'replace') parent[at] = cloneJson(op.value)
    else parent.splice(at, 1)
    return
  }
  if (!isPlainObject(parent)) throw new FormChangeError('目标父节点不是对象或数组')
  const exists = Object.prototype.hasOwnProperty.call(parent, last)
  if (op.op === 'replace' || op.op === 'remove') {
    if (!exists) throw new FormChangeError('replace / remove 的目标不存在', op.path)
  }
  if (op.op === 'remove') {
    delete parent[last]
    return
  }
  defineValue(parent, last, cloneJson(op.value))
}

export function extractLeafPaths(value: unknown, base: Path = ''): Path[] {
  if (Array.isArray(value)) {
    if (!value.length) return [base]
    return value.flatMap((item, index) => extractLeafPaths(item, base + '/' + index))
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    if (!keys.length) return [base]
    return keys.flatMap(key => extractLeafPaths(value[key], base + '/' + escapePointerSegment(key)))
  }
  return [base]
}

function schemaLeaves(fields: readonly FieldSpec[], base: Pointer = []): Pointer[] {
  const leaves: Pointer[] = []
  for (const field of fields) {
    walkField(field, [...base, field.name], leaves)
  }
  return leaves
}

function walkField(field: FieldSpec, path: Pointer, leaves: Pointer[]): void {
  if (field.type === 'object' && field.fields?.length) {
    for (const child of field.fields) walkField(child, [...path, child.name], leaves)
    return
  }
  if (field.type === 'array' && field.items) {
    if (field.items.type === 'object' || field.items.type === 'array') {
      walkField(field.items, [...path, '*'], leaves)
    } else {
      leaves.push([...path, '*'])
    }
    return
  }
  leaves.push(path)
}

function grantsWithSchemaWildcards(grants: readonly Path[]): Pointer[] {
  return grants.map(grant => parsePointer(grant).map(segment => segment === '-' ? '*' : segment))
}

function pointerPrefixMatch(left: Pointer, right: Pointer): boolean {
  return left.length <= right.length && left.every((segment, index) => segment === '*' || segment === right[index])
}

function pointersOverlap(left: Pointer, right: Pointer): boolean {
  const length = Math.min(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== '*' && right[index] !== '*' && left[index] !== right[index]) return false
  }
  return true
}

function schemaLeafAllowed(grants: readonly Path[], target: Pointer, leaf: Pointer): boolean {
  const concrete = leaf.map((segment, index) =>
    segment === '*' && index < target.length ? target[index] : segment)
  return pathIsCovered(grants, pointerOf(concrete))
}

function assertContainerSubtreeAllowed(
  grants: readonly Path[], fields: readonly FieldSpec[], target: Pointer, base: JSONObject | undefined,
): void {
  const targetPath = pointerOf(target)
  const schemaTarget = target.map(segment => /^(0|[1-9][0-9]*|-)$/.test(segment) ? '*' : segment)
  const leaves = schemaLeaves(fields).filter(leaf => pointerPrefixMatch(schemaTarget, leaf))
  if (leaves.some(leaf => !schemaLeafAllowed(grants, target, leaf))) {
    throw new FormChangeError('变更包含不可建议的字段', targetPath)
  }
  const baseAt = base ? getAtSegments(base, target) : { exists: false as const }
  const actualLeaves = baseAt.exists ? extractLeafPaths(baseAt.value, targetPath) : []
  for (const leaf of actualLeaves) {
    if (leaf === targetPath && actualLeaves.length === 1) {
      if (!pathIsCovered(grants, leaf)) {
        // Empty containers still follow the declared subtree grant checked above.
        if (!pathIsCovered(grants, targetPath)) throw new FormChangeError('目标字段不可建议', targetPath)
      }
      continue
    }
    if (!pathIsCovered(grants, leaf)) throw new FormChangeError('变更包含不可建议的字段', targetPath)
  }
}

export function assertChangesAllowed(
  ops: readonly PatchOp[], descriptor: FormDescriptor, fields: readonly FieldSpec[],
  base: JSONObject, candidate: JSONObject,
): void {
  const grants = descriptor.suggestible
  for (const op of ops) {
    const segments = parsePointer(op.path)
    if (!segments.length) throw new FormChangeError('不能修改根节点')
    const target = pointerOf(segments)
    const baseAt = getAtSegments(base, segments)
    const candidateAt = getAtSegments(candidate, segments)
    const field = fieldAtSegments(fields, segments).field
    const isContainerValue = (value: JSONValue) => Array.isArray(value) ||
      (isPlainObject(value) && Object.keys(value).length > 0)
    const touchesContainer = field?.type === 'object' || field?.type === 'array' ||
      (baseAt.exists && isContainerValue(baseAt.value)) ||
      (candidateAt.exists && isContainerValue(candidateAt.value))
    if (!touchesContainer) {
      if (!pathIsCovered(grants, target)) throw new FormChangeError('目标字段不可建议', target)
    } else {
      assertContainerSubtreeAllowed(grants, fields, segments, base)
      if (candidateAt.exists) assertContainerSubtreeAllowed(grants, fields, segments, candidate)
    }
  }
}

function fieldAtSegments(fields: readonly FieldSpec[], segments: Pointer): { field?: FieldSpec, valid: boolean } {
  let candidates: readonly FieldSpec[] | undefined = fields
  let field: FieldSpec | undefined
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]
    if (candidates) {
      field = candidates.find(item => item.name === segment)
      if (!field) return { valid: false }
      candidates = undefined
      continue
    }
    if (!field) return { valid: false }
    if (field.type === 'object') {
      candidates = field.fields
      field = candidates?.find(item => item.name === segment)
      if (!field) return { valid: false }
      candidates = undefined
      continue
    }
    if (field.type === 'array') {
      if (!/^(0|[1-9][0-9]*|-|\*)$/.test(segment)) return { valid: false }
      field = field.items
      if (!field) return { valid: false }
      continue
    }
    return { valid: false }
  }
  return { field, valid: true }
}

function validateSpec(field: FieldSpec, value: unknown, path: Path, issues: Issue[]): void {
  if (value === null) {
    if (!field.nullable) issues.push({ path, message: '不能为 null' })
    return
  }
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string') return void issues.push({ path, message: '必须是字符串' })
      if (field.enum && !field.enum.includes(value)) issues.push({ path, message: '取值不在允许范围内' })
      if (field.maxLength !== undefined && value.length > field.maxLength) issues.push({ path, message: `不能超过 ${field.maxLength} 个字符` })
      if (field.pattern && !new RegExp(field.pattern).test(value)) issues.push({ path, message: '格式不合法' })
      return
    case 'integer':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || (field.type === 'integer' && !Number.isSafeInteger(value))) {
        return void issues.push({ path, message: field.type === 'integer' ? '必须是整数' : '必须是有限数字' })
      }
      if (field.minimum !== undefined && value < field.minimum) issues.push({ path, message: `不能小于 ${field.minimum}` })
      if (field.maximum !== undefined && value > field.maximum) issues.push({ path, message: `不能大于 ${field.maximum}` })
      if (field.enum && !field.enum.includes(value)) issues.push({ path, message: '取值不在允许范围内' })
      return
    case 'boolean':
      if (typeof value !== 'boolean') issues.push({ path, message: '必须是布尔值' })
      return
    case 'array':
      if (!Array.isArray(value)) return void issues.push({ path, message: '必须是数组' })
      if (field.minItems !== undefined && value.length < field.minItems) issues.push({ path, message: `至少需要 ${field.minItems} 项` })
      if (field.maxItems !== undefined && value.length > field.maxItems) issues.push({ path, message: `不能超过 ${field.maxItems} 项` })
      if (field.items) value.forEach((item, index) => validateSpec(field.items!, item, `${path}/${index}`, issues))
      return
    case 'object': {
      if (!isPlainObject(value)) return void issues.push({ path, message: '必须是对象' })
      const allowed = new Set((field.fields ?? []).map(item => item.name))
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) issues.push({ path: path + '/' + escapePointerSegment(key), message: '字段未声明' })
      }
      for (const child of field.fields ?? []) {
        if (!Object.prototype.hasOwnProperty.call(value, child.name)) continue
        validateSpec(child, value[child.name], path + '/' + escapePointerSegment(child.name), issues)
      }
      return
    }
  }
}

export function validateFieldValue(fields: readonly FieldSpec[], value: unknown): Issue[] {
  if (!isPlainObject(value)) return [{ message: '表单值必须是对象' }]
  const issues: Issue[] = []
  const allowed = new Set(fields.map(field => field.name))
  for (const [key, item] of Object.entries(value)) {
    const field = fields.find(candidate => candidate.name === key)
    const path = '/' + escapePointerSegment(key)
    if (!allowed.has(key) || !field) issues.push({ path, message: '字段未声明' })
    else validateSpec(field, item, path, issues)
  }
  return issues
}

export function isFieldPath(fields: readonly FieldSpec[], path: Path): boolean {
  try {
    if (path === '') return true
    return fieldAtSegments(fields, parsePointer(path)).valid
  } catch {
    return false
  }
}

function pathRelevantToGrants(grants: readonly Pointer[], path: Pointer): boolean {
  return grants.some(grant => pointerPrefixMatch(grant, path) || pointerPrefixMatch(path, grant))
}

function validateProjected(
  field: FieldSpec, value: unknown, path: Pointer, grants: readonly Pointer[], issues: Issue[],
): void {
  if (grants.some(grant => pointerPrefixMatch(grant, path))) {
    validateSpec(field, value, pointerOf(path), issues)
    return
  }
  if (!pathRelevantToGrants(grants, path)) return
  if (value === null) {
    if (!field.nullable) issues.push({ path: pointerOf(path), message: '不能为 null' })
    return
  }
  switch (field.type) {
    case 'array': {
      if (!Array.isArray(value)) {
        issues.push({ path: pointerOf(path), message: '必须是数组' })
        return
      }
      if (field.minItems !== undefined && value.length < field.minItems) {
        issues.push({ path: pointerOf(path), message: `至少需要 ${field.minItems} 项` })
      }
      if (field.maxItems !== undefined && value.length > field.maxItems) {
        issues.push({ path: pointerOf(path), message: `不能超过 ${field.maxItems} 项` })
      }
      if (!field.items) return
      value.forEach((item, index) => {
        const child = [...path, String(index)]
        if (!pathRelevantToGrants(grants, child)) return
        validateProjected(field.items!, item, child, grants, issues)
      })
      return
    }
    case 'object': {
      if (!isPlainObject(value)) {
        issues.push({ path: pointerOf(path), message: '必须是对象' })
        return
      }
      const allowed = new Set((field.fields ?? []).map(item => item.name))
      for (const key of Object.keys(value)) {
        const child = [...path, escapePointerSegment(key)]
        const spec = field.fields?.find(item => item.name === key)
        if (!allowed.has(key) || !spec) {
          issues.push({ path: pointerOf(child), message: '字段未声明' })
          continue
        }
        if (!pathRelevantToGrants(grants, child)) continue
        validateProjected(spec, value[key], child, grants, issues)
      }
      return
    }
    default:
      validateSpec(field, value, pointerOf(path), issues)
  }
}

export function assertSchemaAllowed(
  ops: readonly PatchOp[], fields: readonly FieldSpec[], base: JSONObject, candidate: JSONObject,
  readable?: readonly Path[],
): void {
  for (const op of ops) {
    const segments = parsePointer(op.path)
    if (!fieldAtSegments(fields, segments).valid) throw new FormChangeError('路径不在字段声明内', op.path)
  }
  const issues: Issue[] = []
  if (readable === undefined) {
    issues.push(...validateFieldValue(fields, candidate))
  } else {
    const grants = readable.map(path => parsePointer(path))
    const allowed = new Set(fields.map(field => field.name))
    for (const key of Object.keys(candidate)) {
      if (!allowed.has(key)) issues.push({ path: '/' + escapePointerSegment(key), message: '字段未声明' })
    }
    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(candidate, field.name)) continue
      validateProjected(field, candidate[field.name], [field.name], grants, issues)
    }
  }
  if (issues.length) {
    throw new FormChangeError(issues[0].message, issues[0].path)
  }
  void base
}

export function projectValues(values: JSONObject, readable: readonly Path[]): JSONObject {
  if (readable.includes('')) return cloneJson(values)
  const projected = projectNode(values, readable.map(path => parsePointer(path)), [])
  return isPlainObject(projected) ? projected as JSONObject : {}
}

function projectNode(value: unknown, grants: readonly Pointer[], base: Pointer): JSONValue | undefined {
  if (grants.some(grant => pointerPrefixMatch(grant, base))) return cloneJson(value as JSONValue)
  if (Array.isArray(value)) {
    const result: JSONValue[] = []
    for (let index = 0; index < value.length; index += 1) {
      const childBase = [...base, String(index)]
      const relevant = grants.some(grant => pointersOverlap(grant, childBase))
      if (!relevant) {
        result.push(isPlainObject(value[index]) ? {} : null)
        continue
      }
      const next = projectNode(value[index], grants, childBase)
      result.push(next === undefined ? (isPlainObject(value[index]) ? {} : null) : next)
    }
    return result
  }
  if (!isPlainObject(value)) return undefined
  const result: Record<string, JSONValue> = {}
  for (const [key, child] of Object.entries(value)) {
    const childBase = [...base, escapePointerSegment(key)]
    const relevant = grants.some(grant => pointersOverlap(grant, childBase))
    if (!relevant) continue
    const next = projectNode(child, grants, childBase)
    if (next !== undefined) defineValue(result, key, next)
  }
  return result
}

function schemaOfSpec(field: FieldSpec, grants: readonly Pointer[], path: Pointer): Record<string, unknown> | undefined {
  if (!grants.some(grant => pointersOverlap(grant, path))) return undefined
  const schema: Record<string, unknown> = {
    type: field.nullable ? [field.type, 'null'] : field.type,
    description: field.description,
  }
  if (field.minimum !== undefined) schema.minimum = field.minimum
  if (field.maximum !== undefined) schema.maximum = field.maximum
  if (field.minItems !== undefined) schema.minItems = field.minItems
  if (field.maxItems !== undefined) schema.maxItems = field.maxItems
  if (field.enum !== undefined) schema.enum = [...field.enum]
  if (field.maxLength !== undefined) schema.maxLength = field.maxLength
  if (field.pattern !== undefined) schema.pattern = field.pattern
  if (field.type === 'array' && field.items) {
    const itemPath = [...path, '*']
    const item = schemaOfSpec(field.items, grants, itemPath)
    if (item) schema.items = item
  }
  if (field.type === 'object' && field.fields?.length) {
    const properties: Record<string, unknown> = {}
    for (const child of field.fields) {
      const childSchema = schemaOfSpec(child, grants, [...path, child.name])
      if (childSchema) properties[child.name] = childSchema
    }
    if (!Object.keys(properties).length) return undefined
    schema.properties = properties
    schema.additionalProperties = false
  }
  return schema
}

export function schemaForFields(fields: readonly FieldSpec[], readable: readonly Path[]): JSONObject {
  const grants = grantsWithSchemaWildcards(readable)
  const properties: Record<string, JSONValue> = {}
  for (const field of fields) {
    const child = schemaOfSpec(field, grants, [field.name])
    if (child) properties[field.name] = child as JSONValue
  }
  return { type: 'object', properties, additionalProperties: false }
}

export function descriptorFor(input: {
  id: string
  title: string
  fields: readonly FieldSpec[]
  readable: readonly Path[]
  suggestible: readonly Path[]
  dependencies?: Readonly<Record<Path, readonly Path[]>>
}): FormDescriptor {
  const readable = input.readable.slice()
  const suggestible = input.suggestible.filter(path => pathIsCovered(readable, path))
  const dependencies: Record<Path, Path[]> = {}
  for (const [path, deps] of Object.entries(input.dependencies ?? {})) {
    if (!pathIsCovered(readable, path)) continue
    dependencies[path] = deps.filter(dep => pathIsCovered(readable, dep)).slice()
  }
  return {
    id: input.id,
    title: input.title,
    schema: schemaForFields(input.fields, readable),
    readable,
    suggestible,
    ...(Object.keys(dependencies).length ? { dependencies } : {}),
  }
}

export function diffPaths(original: JSONObject, candidate: JSONObject): Path[] {
  return diffAt(original, candidate, [])
}

function diffAt(left: unknown, right: unknown, base: Pointer): Path[] {
  if (jsonEqual(left, right)) return []
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return [pointerOf(base)]
    for (let index = 0; index < left.length; index += 1) {
      if (!jsonEqual(left[index], right[index])) {
        if (isPlainObject(left[index]) && isPlainObject(right[index]) && sameKeys(left[index] as Record<string, unknown>, right[index] as Record<string, unknown>)) {
          return [pointerOf(base)]
        }
        return [pointerOf([...base, String(index)])]
      }
    }
    return [pointerOf(base)]
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)])
    const result: Path[] = []
    for (const key of keys) {
      const hasLeft = Object.prototype.hasOwnProperty.call(left, key)
      const hasRight = Object.prototype.hasOwnProperty.call(right, key)
      const path = [...base, key]
      if (!hasLeft || !hasRight) result.push(pointerOf(path))
      else result.push(...diffAt(left[key], right[key], path))
    }
    return result.sort()
  }
  return [pointerOf(base)]
}

function sameKeys(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => Object.prototype.hasOwnProperty.call(right, key))
}

export function watchedPaths(
  changes: readonly PatchOp[], original: JSONObject, candidate: JSONObject, descriptor: FormDescriptor,
): Path[] {
  const result = new Set<Path>()
  for (const op of changes) {
    result.add(op.path)
    const segments = parsePointer(op.path)
    if (segments.length && /^(0|[1-9][0-9]*|-)$/.test(segments[segments.length - 1])) {
      result.add(pointerOf(segments.slice(0, -1)))
    }
    // 修改数组子项时，把最近的真实数组也纳入比较；重排或增删会让旧下标指向别人。
    for (let length = segments.length - 1; length > 0; length -= 1) {
      const ancestor = getAtSegments(original, segments.slice(0, length))
      if (ancestor.exists && Array.isArray(ancestor.value)) {
        result.add(pointerOf(segments.slice(0, length)))
        break
      }
    }
  }
  for (const path of diffPaths(original, candidate)) result.add(path)
  const deps = descriptor.dependencies ?? {}
  for (const [target, dependencies] of Object.entries(deps)) {
    const targetPointer = parsePointer(target)
    if ([...result].some(path => pointersOverlap(parsePointer(path), targetPointer))) {
      for (const dependency of dependencies) result.add(dependency)
    }
  }
  return [...result].sort()
}

export function compareProposal(
  original: JSONObject, current: JSONObject, proposed: JSONObject, paths: readonly Path[],
): { items: ProposalItem[], conflicts: Path[] } {
  const items: ProposalItem[] = []
  const conflicts: Path[] = []
  for (const path of paths) {
    const originalValue = expectedAt(original, path)
    const currentValue = expectedAt(current, path)
    const proposedValue = expectedAt(proposed, path)
    const desired = proposedValue.exists ? proposedValue.value : undefined
    const currentRaw = currentValue.exists ? currentValue.value : undefined
    const originalRaw = originalValue.exists ? originalValue.value : undefined
    let state: ProposalState = 'ready'
    let reason: string | undefined
    if (currentValue.exists === proposedValue.exists && jsonEqual(currentRaw, desired)) {
      state = 'satisfied'
      reason = '当前内容已满足建议'
    } else if (currentValue.exists === originalValue.exists && jsonEqual(currentRaw, originalRaw)) {
      state = 'ready'
    } else {
      state = 'conflict'
      reason = '当前内容与读取时、建议值均不同'
      conflicts.push(path)
    }
    items.push({ path, original: originalValue, current: currentValue, proposed: proposedValue, state, reason })
  }
  return { items, conflicts }
}

export function expectedFromCurrent(current: JSONObject, paths: readonly Path[]): ExpectedValue[] {
  return paths.map(path => expectedAt(current, path))
}

export function validateExpected(current: JSONObject, expected: readonly ExpectedValue[]): Path[] {
  const conflicts: Path[] = []
  for (const item of expected) {
    const found = getAtPath(current, item.path)
    if (found.exists !== item.exists || (item.exists && (!found.exists || !jsonEqual(found.value, item.value)))) {
      conflicts.push(item.path)
    }
  }
  return conflicts
}

export function normalizeValidationResult(raw: unknown): ValidationResult {
  if (!isPlainObject(raw) || typeof raw.valid !== 'boolean') {
    return { valid: false, issues: [{ message: '适配器返回了无效的校验结果' }] }
  }
  if (raw.valid) {
    if (raw.effects !== undefined) {
      if (!Array.isArray(raw.effects)) {
        return { valid: false, issues: [{ message: 'effects 必须是 JSON Patch 数组' }] }
      }
      try {
        const effects = normalizeFormChanges(raw.effects)
        return { valid: true, ...(effects.length ? { effects } : {}) }
      } catch (error) {
        return { valid: false, issues: [{ message: error instanceof Error ? error.message : 'effects 无效' }] }
      }
    }
    return { valid: true }
  }
  const issues = Array.isArray(raw.issues)
    ? raw.issues.flatMap((item): Issue[] => {
        if (!isPlainObject(item) || typeof item.message !== 'string' || !item.message.trim()) return []
        return [{ ...(typeof item.path === 'string' ? { path: item.path } : {}), message: item.message }]
      })
    : []
  return { valid: false, issues: issues.length ? issues : [{ message: '校验未通过' }] }
}

export function normalizeApplyResult(raw: unknown): ApplyResult {
  if (!isPlainObject(raw) || typeof raw.state !== 'string') {
    return { state: 'rejected', issues: [{ message: '适配器返回了无效的更新结果' }] }
  }
  if (raw.state === 'unchanged' || raw.state === 'stale') return { state: raw.state }
  if (raw.state === 'applied' || raw.state === 'conflict') {
    const paths = Array.isArray(raw.paths) ? raw.paths.filter((item): item is string => typeof item === 'string') : []
    return raw.state === 'applied' ? { state: 'applied', paths } : { state: 'conflict', paths }
  }
  if (raw.state === 'rejected') {
    const issues = Array.isArray(raw.issues)
      ? raw.issues.flatMap((item): Issue[] => isPlainObject(item) && typeof item.message === 'string'
        ? [{ ...(typeof item.path === 'string' ? { path: item.path } : {}), message: item.message }]
        : [])
      : []
    return { state: 'rejected', issues: issues.length ? issues : [{ message: '更新被拒绝' }] }
  }
  return { state: 'rejected', issues: [{ message: '未知的更新结果' }] }
}

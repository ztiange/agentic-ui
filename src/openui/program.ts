import { createParser, type ParseResult } from '@openuidev/react-lang'
import { evaluate } from '@openuidev/lang-core'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import type { Fields } from '../application.ts'

export type OpenUIFilters = Readonly<Record<string, {
  label?: string
  options: readonly { label?: string, value: string | number }[]
}>>

const FORBIDDEN_COMPONENTS = new Set([
  'Form',
  'EditableTable',
  'Modal',
])

function checkNode(node: unknown, forbidden: Set<string>): boolean {
  if (Array.isArray(node)) return node.every(item => checkNode(item, forbidden))
  if (!node || typeof node !== 'object') return true
  const item = node as Record<string, unknown>
  if (item.type === 'element') {
    if (typeof item.typeName !== 'string' || forbidden.has(item.typeName)) return false
    return checkNode(item.props, forbidden)
  }
  return Object.values(item).every(value => checkNode(value, forbidden))
}

function referencesQuery(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(referencesQuery)
  if (!node || typeof node !== 'object') return false
  const item = node as Record<string, unknown>
  if (item.k === 'RuntimeRef' && item.refType === 'query') return true
  if (item.name === 'Each') {
    const args = Array.isArray(item.args) ? item.args : []
    if (!referencesQuery(args[0])) return false
  }
  return Object.values(item).some(referencesQuery)
}

function hasValidEachBindings(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(hasValidEachBindings)
  if (!node || typeof node !== 'object') return true
  const item = node as Record<string, unknown>
  if (item.name === 'Each') {
    const args = Array.isArray(item.args) ? item.args : []
    if (!referencesQuery(args[0])) return false
  }
  return Object.values(item).every(hasValidEachBindings)
}

function stateRefsOf(node: unknown, refs = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) stateRefsOf(item, refs)
    return refs
  }
  if (!node || typeof node !== 'object') return refs
  const item = node as Record<string, unknown>
  if (item.k === 'StateRef' && typeof item.n === 'string') refs.add(item.n)
  for (const value of Object.values(item)) stateRefsOf(value, refs)
  return refs
}

/**
 * 会话内卡片只允许一个已注册只读 Query。Form、Mutation、定时刷新和默认数据在
 * 首版都拒绝，避免生成程序自行扩大工具面或伪造首屏结果。
 */
export function parseOpenUIProgram(program: string, tool: string, filters?: OpenUIFilters): ParseResult | null {
  if (!program.trim() || program.length > 12_000) return null
  const parsed = createParser(openuiLibrary.toJSONSchema(), openuiLibrary.root).parse(program)
  const queries = parsed.queryStatements
  const query = queries[0]
  if (!parsed.root || parsed.meta.incomplete || parsed.meta.unresolved.length || parsed.meta.errors.length ||
      parsed.mutationStatements.length || queries.length !== 1 || !query.complete || query.refreshAST ||
      query.defaultsAST || query.toolAST?.k !== 'Str' || query.toolAST.v !== tool ||
      !checkNode(parsed.root, FORBIDDEN_COMPONENTS) || !referencesQuery(parsed.root) ||
      !hasValidEachBindings(parsed.root) ||
      [...stateRefsOf(parsed.root)].some(name => !query.deps?.includes(name))) return null
  if (filters) {
    const evaluated = evaluateQueryArgs(parsed)
    if (!evaluated) return null
    for (const [name, declaration] of Object.entries(filters)) {
      if (!Object.hasOwn(evaluated, name)) continue
      const value = evaluated[name]
      if (!declaration.options.some(option => option.value === value ||
          (typeof option.value === 'number' && typeof value === 'string' &&
            value.trim() !== '' && Number(value) === option.value))) return null
    }
  }
  return parsed
}

export function programFromArgs(argsRaw: string, tool: string, filters?: OpenUIFilters) {
  try {
    const args = JSON.parse(argsRaw)
    const program: unknown = args?.card
    return typeof program === 'string' && parseOpenUIProgram(program, tool, filters) ? program : null
  } catch {
    return null
  }
}

/**
 * 首屏 Tool 调用必须先于卡片挂载。开发宿主用这里求值出的初始 Query 参数
 * 创建真实快照，卡片挂载时再由服务端复核这份参数。
 */
function evaluateQueryArgs(parsed: ParseResult): Fields | null {
  const args = parsed.queryStatements[0]?.argsAST
  if (!args) return null
  try {
    const schema = openuiLibrary.toJSONSchema()
    const functions = Object.fromEntries(Object.entries(schema.functions ?? {}).map(([name, spec]) => {
      const fn = openuiLibrary.functions[name]?.fn
      return [name, { ...spec, fn }]
    }))
    const value = evaluate(args, {
      getState: name => parsed.stateDeclarations[name],
      resolveRef: () => undefined,
      functions,
      actions: schema.actions,
    })
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null
  } catch {
    return null
  }
}

export function queryArgsOfProgram(program: string, tool: string, filters?: OpenUIFilters): Fields | null {
  const parsed = parseOpenUIProgram(program, tool, filters)
  return parsed ? evaluateQueryArgs(parsed) : null
}

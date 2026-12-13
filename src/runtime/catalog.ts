import { isDeepStrictEqual } from 'node:util'
import type { Plugin, Tool, Surface, Form, Fields, Action } from '../plugin.ts'
import type { Schema } from '../schema.ts'
import { AgenticError, CODES } from '../protocol.ts'
import { jsonSchemaOf, validateFieldList, SELECTION_MAX } from '../registry.ts'

function invalid(message: string): never {
  throw new AgenticError(500, CODES.badPlugin, message)
}
function checkId(id: string) {
  if (typeof id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(id)) invalid('无效的标识 ' + id)
}
function checkSchema(schema: Schema, where: string) {
  if (typeof schema?.parse !== 'function') invalid(where + ' 缺少数据契约')
  validateFieldList(schema.fields, where)
}
function checkForm(form: Form) {
  checkSchema(form.fields, form.id)
  const names = new Set(form.fields.fields.map(field => field.name))
  if (!Array.isArray(form.agentFields) || form.agentFields.some(f => !names.has(f)) ||
      new Set(form.agentFields).size !== form.agentFields.length) invalid(form.id + ' 可建议字段无效')
  if (!Array.isArray(form.actions)) invalid(form.id + ' 缺少动作声明')
  const seen = new Set<string>()
  for (const action of form.actions as Action[]) {
    checkId(action.id)
    if (seen.has(action.id)) invalid(form.id + ' 动作重复 ' + action.id)
    seen.add(action.id)
    if (!action.label?.trim() || typeof action.inputFrom !== 'function' ||
        typeof action.executor?.execute !== 'function') invalid(action.id + ' 动作或执行器无效')
    checkSchema(action.executor.input, action.id)
    checkSchema(action.executor.output, action.id)
  }
}

/** 所有索引都从 Plugin.tools 单向建立，安装失败不会修改现有目录。 */
export function collectPlugins(plugins: readonly Plugin[]) {
  const ids = new Set<string>()
  const tools = new Map<string, Tool>()
  const surfaces = new Map<string, Surface>()
  const renderers = new Map<string, Map<string, Schema>>()
  const owners = new Map<string, string>()
  for (const plugin of plugins) {
    checkId(plugin?.id)
    if (ids.has(plugin.id)) invalid('重复插件 ' + plugin.id)
    ids.add(plugin.id)
    if (!Array.isArray(plugin.tools) || !plugin.tools.length) invalid(plugin.id + ' 缺少工具')
    const views = new Map<string, Schema>()
    renderers.set(plugin.id, views)
    for (const tool of plugin.tools as Tool[]) {
      checkId(tool?.id)
      if (tools.has(tool.id)) invalid('工具重名 ' + tool.id)
      tools.set(tool.id, tool)
      if (!tool.description?.trim() || typeof tool.resolver?.resolve !== 'function' ||
          typeof tool.toAgent !== 'function') invalid(tool.id + ' 工具声明不完整')
      checkSchema(tool.resolver.input, tool.id)
      checkSchema(tool.resolver.output, tool.id)
      const s = tool.surface
      if (!s) continue
      checkId(s.id)
      checkId(s.rendererId)
      if (!s.title?.trim() || !['view','form'].includes(s.kind)) invalid(s.id + ' 界面声明无效')
      if (s.selection && (!s.selection.noun?.trim() || (s.selection.max !== undefined &&
          (!Number.isInteger(s.selection.max) || s.selection.max < 1 || s.selection.max > SELECTION_MAX)))) {
        invalid(s.id + ' 选中声明无效')
      }
      if (surfaces.has(s.id) && surfaces.get(s.id) !== s) invalid('界面 ID 冲突 ' + s.id)
      surfaces.set(s.id, s)
      checkSchema(s.dataSchema, s.id)
      if (!isDeepStrictEqual(tool.resolver.output.fields, s.dataSchema.fields)) invalid(s.id + ' 输出契约不一致')
      const owner = owners.get(s.rendererId)
      if (owner && owner !== plugin.id) invalid('视图 ' + s.rendererId + ' 重名')
      owners.set(s.rendererId, plugin.id)
      const prior = views.get(s.rendererId)
      if (prior && !isDeepStrictEqual(prior.fields, s.dataSchema.fields)) invalid(s.rendererId + ' 输出契约冲突')
      views.set(s.rendererId, s.dataSchema)
      if (s.kind === 'form') {
        checkForm(s)
        if (tool.resolver.input.fields.some(f => f.name === 'draft')) invalid('draft 是表单建议保留参数')
      }
    }
  }
  return { tools, surfaces, renderers }
}

export function describeTool(tool: Tool) {
  const surface = tool.surface
  const fields = tool.resolver.input.fields
  const properties: Fields = Object.fromEntries(fields.map(f => [f.name, jsonSchemaOf(f)]))
  let description = tool.description
  if (surface?.kind === 'form' && surface.agentFields.length) {
    const suggested = surface.fields.fields.filter(f => surface.agentFields.includes(f.name))
    properties.draft = { type: 'object', additionalProperties: false,
      properties: Object.fromEntries(suggested.map(f => [f.name, jsonSchemaOf(f)])) }
    description += ' draft 只提出建议，由用户在表单核对并提交。'
  }
  return {
    name: tool.id, description, kind: surface ? 'surface' as const : 'read' as const,
    ...(surface ? { surfaceId: surface.id, title: surface.title } : {}),
    parameters: { type: 'object', properties, additionalProperties: false,
      required: fields.filter(f => f.required).map(f => f.name) },
  }
}

export function publicSurfaceOf(s: Surface) {
  return { id: s.id, title: s.title, kind: s.kind, selection: s.selection ?? null }
}

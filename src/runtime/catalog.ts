import { isDeepStrictEqual } from 'node:util'
import type { Application, Capability, Tool, Surface, Form, Fields, Action } from '../application.ts'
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

/** 所有索引都从 Capability.tools 单向建立，安装失败不会修改现有目录。 */
export function collectApplications(applications: readonly Application[]) {
  const appIds = new Set<string>()
  const ids = new Set<string>()
  const tools = new Map<string, Tool>()
  const surfaces = new Map<string, Surface>()
  const renderers = new Map<string, Map<string, Schema>>()
  const owners = new Map<string, string>()
  const skillsByTool = new Map<string, readonly string[]>()
  for (const app of applications) {
    checkId(app?.id)
    if (appIds.has(app.id)) invalid('重复应用 ' + app.id)
    appIds.add(app.id)
    if (typeof app.name !== 'string' || !app.name.trim()) invalid(app.id + ' 缺少应用名称')
    if (app.description !== undefined && typeof app.description !== 'string') invalid(app.id + ' 应用描述无效')
    if (app.skills !== undefined && (!Array.isArray(app.skills) ||
        app.skills.some(skill => typeof skill !== 'string' || !skill.trim()))) invalid(app.id + ' 应用技能无效')
    if (!Array.isArray(app.capabilities) || !app.capabilities.length) invalid(app.id + ' 缺少能力')
    const skills = app.skills?.slice() ?? []
    for (const capability of app.capabilities) register(capability, skills)
  }
  return { tools, surfaces, renderers, skillsByTool }

  function register(capability: Capability, skills: readonly string[]) {
    checkId(capability?.id)
    if (ids.has(capability.id)) invalid('重复能力 ' + capability.id)
    ids.add(capability.id)
    if (!Array.isArray(capability.tools) || !capability.tools.length) invalid(capability.id + ' 缺少工具')
    const views = new Map<string, Schema>()
    renderers.set(capability.id, views)
    for (const tool of capability.tools as Tool[]) {
      checkId(tool?.id)
      if (tools.has(tool.id)) invalid('工具重名 ' + tool.id)
      tools.set(tool.id, tool)
      if (skills.length) skillsByTool.set(tool.id, skills)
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
      if (owner && owner !== capability.id) invalid('视图 ' + s.rendererId + ' 重名')
      owners.set(s.rendererId, capability.id)
      const prior = views.get(s.rendererId)
      if (prior && !isDeepStrictEqual(prior.fields, s.dataSchema.fields)) invalid(s.rendererId + ' 输出契约冲突')
      views.set(s.rendererId, s.dataSchema)
      if (s.kind === 'form') {
        checkForm(s)
        if (tool.resolver.input.fields.some(f => f.name === 'draft')) invalid('draft 是表单建议保留参数')
      }
    }
  }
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

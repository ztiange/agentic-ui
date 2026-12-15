import { isDeepStrictEqual } from 'node:util'
import {
  isOpenUIConversation, placementOf, rendererOf,
  type Application, type Capability, type Tool, type Surface, type Form, type Fields,
  type Action, type FilterDeclaration, type RowLink,
} from '../application.ts'
import type { Schema } from '../schema.ts'
import { AgenticError, CODES } from '../protocol.ts'
import { jsonSchemaOf, validateFieldList, SELECTION_MAX } from '../registry.ts'
import { isFieldPath, parsePointer, pathIsCovered, pointerOf } from '../form/core.ts'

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
  if (form.readable !== undefined) {
    if (!Array.isArray(form.readable)) invalid(form.id + ' 可读路径必须是数组')
    const seen = new Set<string>()
    for (const path of form.readable) {
      let parsed: readonly string[]
      try { parsed = parsePointer(path) } catch { invalid(form.id + ' 可读路径非法：' + String(path)) }
      if (!parsed.length || path === '' || !isFieldPath(form.fields.fields, path)) {
        invalid(form.id + ' 可读路径未在字段声明中：' + String(path))
      }
      if (seen.has(pointerOf(parsed))) invalid(form.id + ' 可读路径重复：' + path)
      seen.add(pointerOf(parsed))
    }
    if (form.suggestible !== undefined) {
      if (!Array.isArray(form.suggestible)) invalid(form.id + ' 可建议路径必须是数组')
      const suggested = new Set<string>()
      for (const path of form.suggestible) {
        let parsed: readonly string[]
        try { parsed = parsePointer(path) } catch { invalid(form.id + ' 可建议路径非法：' + String(path)) }
        if (!parsed.length || path === '' || !isFieldPath(form.fields.fields, path)) {
          invalid(form.id + ' 可建议路径未在字段声明中：' + String(path))
        }
        if (!pathIsCovered(form.readable, path)) invalid(form.id + ' 可建议路径超出可读范围：' + path)
        if (suggested.has(pointerOf(parsed))) invalid(form.id + ' 可建议路径重复：' + path)
        suggested.add(pointerOf(parsed))
      }
    }
    if (form.dependencies !== undefined) {
      if (!form.dependencies || typeof form.dependencies !== 'object' || Array.isArray(form.dependencies)) {
        invalid(form.id + ' 依赖声明必须是对象')
      }
      for (const [target, dependencies] of Object.entries(form.dependencies)) {
        let parsedTarget: readonly string[]
        try { parsedTarget = parsePointer(target) } catch { invalid(form.id + ' 依赖目标路径非法：' + target) }
        if (!parsedTarget.length || !isFieldPath(form.fields.fields, target)) {
          invalid(form.id + ' 依赖目标未在字段声明中：' + target)
        }
        if (!pathIsCovered(form.readable, target)) invalid(form.id + ' 依赖目标超出可读范围：' + target)
        if (!Array.isArray(dependencies)) invalid(form.id + ' 依赖列表必须是数组：' + target)
        for (const dependency of dependencies) {
          let parsedDependency: readonly string[]
          try { parsedDependency = parsePointer(dependency) } catch {
            invalid(form.id + ' 依赖字段路径非法：' + String(dependency))
          }
          if (!parsedDependency.length || !isFieldPath(form.fields.fields, dependency)) {
            invalid(form.id + ' 依赖字段未在字段声明中：' + String(dependency))
          }
          if (!pathIsCovered(form.readable, dependency)) {
            invalid(form.id + ' 依赖字段超出可读范围：' + dependency)
          }
        }
      }
    }
  } else if (form.suggestible !== undefined || form.dependencies !== undefined) {
    invalid(form.id + ' 声明可建议路径或依赖前必须先声明 readable')
  }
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

function checkFilters(surface: Surface, tool: Tool) {
  if (surface.filters === undefined) return
  if (!surface.filters || typeof surface.filters !== 'object' || Array.isArray(surface.filters)) {
    invalid(surface.id + ' 的筛选声明必须是对象')
  }
  const inputs = new Map(tool.resolver.input.fields.map(field => [field.name, field]))
  for (const [name, filter] of Object.entries(surface.filters as Record<string, FilterDeclaration>)) {
    const field = inputs.get(name)
    if (!field) invalid(surface.id + ' 的筛选字段未在 Resolver 输入中声明：' + name)
    if (!['string', 'integer', 'number'].includes(field.type)) invalid(surface.id + ' 的筛选字段只支持标量：' + name)
    if (!filter || typeof filter !== 'object' || !filter.label?.trim() || !Array.isArray(filter.options) || !filter.options.length) {
      invalid(surface.id + ' 的筛选 ' + name + ' 无效')
    }
    const seen: unknown[] = []
    for (const option of filter.options) {
      if (!option || typeof option !== 'object' || !option.label?.trim() ||
          (typeof option.value !== 'string' && !Number.isFinite(option.value))) {
        invalid(surface.id + ' 的筛选 ' + name + ' 含无效选项')
      }
      if ((field.type === 'string') !== (typeof option.value === 'string') ||
          (field.type === 'integer' && !Number.isSafeInteger(option.value))) {
        invalid(surface.id + ' 的筛选 ' + name + ' 选项类型不匹配')
      }
      if (field.enum && !field.enum.includes(option.value)) invalid(surface.id + ' 的筛选 ' + name + ' 选项超出输入枚举')
      if (seen.includes(option.value)) invalid(surface.id + ' 的筛选 ' + name + ' 选项重复')
      seen.push(option.value)
    }
  }
}

function checkRowLinks(surface: Surface) {
  if (surface.rowLinks === undefined) return
  if (!Array.isArray(surface.rowLinks)) invalid(surface.id + ' 的 rowLinks 必须是数组')
  const ids = new Set<string>()
  for (const link of surface.rowLinks as readonly RowLink[]) {
    checkId(link?.id)
    if (ids.has(link.id)) invalid(surface.id + ' 的 rowLink 重复：' + link.id)
    ids.add(link.id)
    if (!link.label?.trim() || !link.source?.trim() || !link.targetTool?.trim() ||
        !link.argsFromRow || typeof link.argsFromRow !== 'object' || Array.isArray(link.argsFromRow)) {
      invalid(surface.id + ' 的 rowLink ' + link.id + ' 声明不完整')
    }
    const source = surface.dataSchema.fields.find(field => field.name === link.source)
    if (!source || source.type !== 'array' || source.items?.type !== 'object') {
      invalid(surface.id + ' 的 rowLink 来源必须是对象数组：' + link.source)
    }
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
  validateRowTargets()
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
      const openuiConversation = isOpenUIConversation(tool.surface)
      if (tool.answer !== undefined &&
          ((tool.surface && !openuiConversation) || typeof tool.answer?.prompt !== 'function')) {
        invalid(tool.id + ' 的回答扩展需要只读查询工具或 conversation OpenUI View')
      }
      if (openuiConversation && tool.answer === undefined) invalid(tool.id + ' 的 conversation OpenUI View 缺少提示词')
      const s = tool.surface
      if (!s) continue
      checkId(s.id)
      if (!s.title?.trim() || !['view','form'].includes(s.kind)) invalid(s.id + ' 界面声明无效')
      if (s.rendererId !== undefined && s.renderer !== undefined) invalid(s.id + ' 不能同时声明 rendererId 和 renderer')
      let renderer
      try { renderer = rendererOf(s) } catch { invalid(s.id + ' 缺少渲染声明') }
      const placement = placementOf(s)
      if (!['conversation','workspace'].includes(placement)) invalid(s.id + ' 展示位置无效')
      if (renderer.type === 'custom') {
        checkId(renderer.id)
        if (placement !== 'workspace') invalid(s.id + ' 的定制 Renderer 首版只支持 workspace')
      } else if (s.kind !== 'view' || placement !== 'conversation') {
        invalid(s.id + ' 的 OpenUI Renderer 首版只支持 view + conversation')
      }
      if (s.selection && (!s.selection.noun?.trim() || (s.selection.max !== undefined &&
          (!Number.isInteger(s.selection.max) || s.selection.max < 1 || s.selection.max > SELECTION_MAX)))) {
        invalid(s.id + ' 选中声明无效')
      }
      if (surfaces.has(s.id) && surfaces.get(s.id) !== s) invalid('界面 ID 冲突 ' + s.id)
      surfaces.set(s.id, s)
      checkSchema(s.dataSchema, s.id)
      if (!isDeepStrictEqual(tool.resolver.output.fields, s.dataSchema.fields)) invalid(s.id + ' 输出契约不一致')
      checkFilters(s, tool)
      checkRowLinks(s)
      if (renderer.type === 'custom') {
        const owner = owners.get(renderer.id)
        if (owner && owner !== capability.id) invalid('视图 ' + renderer.id + ' 重名')
        owners.set(renderer.id, capability.id)
        const prior = views.get(renderer.id)
        if (prior && !isDeepStrictEqual(prior.fields, s.dataSchema.fields)) invalid(renderer.id + ' 输出契约冲突')
        views.set(renderer.id, s.dataSchema)
      }
      if (s.kind === 'form') {
        checkForm(s)
        if (tool.resolver.input.fields.some(f => f.name === 'draft')) invalid('draft 是表单建议保留参数')
        if (renderer.type !== 'custom' || placement !== 'workspace') invalid(s.id + ' Form 必须使用工作区定制 Renderer')
        if (s.filters || s.rowLinks) invalid(s.id + ' Form 不能声明 OpenUI 筛选或行入口')
      }
    }
  }

  function validateRowTargets() {
    for (const surface of surfaces.values()) {
      for (const link of surface.rowLinks ?? []) {
        const target = tools.get(link.targetTool)
        // 查询能力可以独立启用。目标 Form 未安装时保留声明，由客户端按会话权限隐藏入口；
        // 目标已安装时再做字段与表单类型校验。
        if (!target) continue
        if (target.surface?.kind !== 'form') invalid(surface.id + ' 的 rowLink 目标必须是已注册 Form：' + link.targetTool)
        const source = surface.dataSchema.fields.find(field => field.name === link.source)!.items!.fields!
        const targetInputs = new Map(target.resolver.input.fields.map(field => [field.name, field]))
        if (!Object.keys(link.argsFromRow).length) invalid(surface.id + ' 的 rowLink 必须映射至少一个目标参数')
        for (const [targetField, rowField] of Object.entries(link.argsFromRow)) {
          const to = targetInputs.get(targetField)
          const from = source.find(field => field.name === rowField)
          if (!to || !from) invalid(surface.id + ' 的 rowLink 字段映射无效：' + targetField + ' ← ' + rowField)
          if (to.type !== from.type) invalid(surface.id + ' 的 rowLink 字段类型不匹配：' + targetField + ' ← ' + rowField)
        }
      }
    }
  }
}

export function describeTool(tool: Tool) {
  const surface = tool.surface
  const fields = tool.resolver.input.fields
  const properties: Fields = Object.fromEntries(fields.map(f => [f.name, jsonSchemaOf(f)]))
  let description = tool.description
  const conversationOpenUI = isOpenUIConversation(surface)
  if (conversationOpenUI && tool.answer) {
    if (Object.hasOwn(properties, 'card')) invalid(tool.id + ' 的 card 是 OpenUI 保留参数')
    properties.card = {
      type: 'string',
      maxLength: 12_000,
      description: 'openui-lang 布局程序。与业务参数在同一次工具调用里提交，由当前工具声明决定是否可用。',
    }
    description += ' 交互会话中同一次调用还需提供 card；卡片只展示本次已授权的只读结果。'
  }
  if (surface?.kind === 'form' && surface.readable === undefined && surface.agentFields.length) {
    const suggested = surface.fields.fields.filter(f => surface.agentFields.includes(f.name))
    properties.draft = { type: 'object', additionalProperties: false,
      properties: Object.fromEntries(suggested.map(f => [f.name, jsonSchemaOf(f)])) }
    description += ' draft 只提出建议，由用户在表单核对并提交。'
  }
  return {
    name: tool.id, description, kind: surface && !conversationOpenUI ? 'surface' as const : 'read' as const,
    ...(surface ? { surfaceId: surface.id, title: surface.title } : {}),
    parameters: { type: 'object', properties, additionalProperties: false,
      required: fields.filter(f => f.required).map(f => f.name) },
  }
}

export function publicSurfaceOf(s: Surface) {
  const renderer = rendererOf(s)
  return {
    id: s.id, title: s.title, kind: s.kind, selection: s.selection ?? null,
    renderer, placement: placementOf(s),
  }
}

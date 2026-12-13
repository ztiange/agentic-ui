/**
 * 界面登记：助手能「把任务转给 UI」的面，全部在领域里登记一次。
 *
 * 登记是唯一来源：模型工具名、工具入参 schema、工具描述、host 侧校验、提示段都从这里派生。
 * 框架不内置任何业务面的形状 —— 没有登记的面，助手只能如实说没接入，不得发明入口。
 *
 * 三条硬规矩（写进派生出来的描述里，模型与人都按它读）：
 * 1. 打开（不带 draft）只做导航：不带草稿、不发任何业务写。
 * 2. 草稿（draft）只进界面本地状态：零业务写，人可以改；落锤永远由人按。
 * 3. `lands` 必须写清「由人按什么才落锤」—— 描述与提示段都从这里取，不另写一套。
 *
 * 标识一律是不透明字符串：任务 id、对象 id、参数与草稿里的 id 列表都是 string，
 * 契约不假设主键是自增整数。领域适配器在边界与后端互转。
 */
import { AgenticError, CODES } from './protocol.ts'

export type FieldType = 'string'|'integer'|'number'|'boolean'|'array'|'object'

/**
 * 字段声明的附属项按类型解释：
 * - `required` 只在整单语义（`cleanDraft(..., 'whole')`）下强制；草稿的必填写在 `draft.required`。
 * - `enum` / `maxLength` / `pattern` 只适用于 string 与 integer（`maxLength`、`pattern` 仅 string）。
 * - `items` 仅 array；`fields` 仅 object，且同样按白名单清洗。
 */
export type FieldSpec = { name: string, type: FieldType, description: string, nullable?: boolean, trim?: boolean, required?: boolean, enum?: (string|number)[], maxLength?: number, minimum?: number, maximum?: number, default?: string | number | boolean, pattern?: string, minItems?: number, maxItems?: number, items?: FieldSpec, fields?: FieldSpec[], }

export type SurfaceKind = 'form'|'view'|'panel'|'editor'

export type SurfaceScope = 'task'|'page'|'object'

export type SurfaceSelection = { noun: string, max?: number, }

/**
 * `scope` 决定导航作用域：`task` 要会话已绑定任务，`page` 不依赖任务，`object` 按参数定位对象。
 * `draft` 为 null 表示只导航、不收草稿。
 * `selection` 可选：声明这个面允许人把条目「添加到对话」——`noun` 是条目类别词（给 prompt 段用），
 * `max` 是上限。没声明的面不可选，选了也到不了会话。
 */
export type Surface = { id: string, title: string, intent: string, kind: SurfaceKind, scope: SurfaceScope, appliesTo?: { objectTypes?: string[], taskTypes?: string[] }, params: FieldSpec[], inputSchema?: import('./schema.ts').Schema, queryTool?: string, draft: null | { fields: FieldSpec[], required?: string[] }, selection?: SurfaceSelection, lands: string, }


const FIELD_TYPES =  ((['string', 'integer', 'number', 'boolean', 'array', 'object']) as const)
const SURFACE_KINDS =  ((['form', 'view', 'panel', 'editor']) as const)
const SURFACE_SCOPES =  ((['task', 'page', 'object']) as const)
const FIELD_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/
const SURFACE_ID_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
/** 选中上限的硬顶：prompt 段按条展开，声明得再大也不能无限。 */
export const SELECTION_MAX = 50
/** 没声明 `max` 时的默认上限。 */
export const DEFAULT_SELECTION_MAX = 20

/**
 * 校验一份登记；任何一条不成立都在装配期抛错，不等到运行期才发现。
 *
 * 装配期失败是故意的：登记写错（比如两个面派生出同一个工具名）会让模型面与 host 校验分叉，
 * 那是最难查的一类错。
 * @param [prefix] 工具名前缀；给定时一并校验派生工具名唯一
 */
export function validateRegistry(surfaces: unknown, prefix: string = 'ui'): Surface[] {
  if (!Array.isArray(surfaces) || surfaces.length === 0) {
    throw new AgenticError(500, 'bad-registry', '界面登记必须是非空数组')
  }
  const ids: Set<string> = new Set()
  const toolNames: Set<string> = new Set()
  for (const surface of surfaces) {
    if (surface === null || typeof surface !== 'object') {
      throw new AgenticError(500, 'bad-registry', '登记条目必须是对象')
    }
    const item =  (surface as Record<string, unknown>)
    const id = typeof item.id === 'string' ? item.id : ''
    if (!SURFACE_ID_RE.test(id)) {
      throw new AgenticError(500, 'bad-registry', `界面 id 不合法（只允许小写字母开头的点/下划线/连字符分段）：${String(item.id)}`)
    }
    if (ids.has(id)) throw new AgenticError(500, 'bad-registry', `界面 id 重复：${id}`)
    ids.add(id)

    for (const key of  ((['title', 'intent', 'lands']) as const)) {
      const value = item[key]
      if (typeof value !== 'string' || value.trim() === '') {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 ${key} 必须是非空字符串`)
      }
    }
    if (!SURFACE_KINDS.includes( (item.kind as SurfaceKind))) {
      throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 kind 必须是 ${SURFACE_KINDS.join(' / ')}`)
    }
    if (!SURFACE_SCOPES.includes( (item.scope as SurfaceScope))) {
      throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 scope 必须是 ${SURFACE_SCOPES.join(' / ')}`)
    }

    validateFieldList(item.params, `界面 ${id} 的 params`)
    const draft = item.draft
    if (draft !== null) {
      if (draft === undefined || typeof draft !== 'object' || Array.isArray(draft)) {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 draft 必须是 null 或 { fields, required? }`)
      }
      const spec =  (draft as { fields?: unknown, required?: unknown })
      const fields = validateFieldList(spec.fields, `界面 ${id} 的 draft.fields`)
      if (spec.required !== undefined) {
        if (!Array.isArray(spec.required)) {
          throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 draft.required 必须是字段名数组`)
        }
        for (const name of spec.required) {
          if (typeof name !== 'string' || !fields.some((field) => field.name === name)) {
            throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 draft.required 引用了未声明的字段：${String(name)}`)
          }
        }
      }
    }

    const appliesTo = item.appliesTo
    if (appliesTo !== undefined) {
      if (appliesTo === null || typeof appliesTo !== 'object' || Array.isArray(appliesTo)) {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 appliesTo 必须是对象`)
      }
      for (const key of  ((['objectTypes', 'taskTypes']) as const)) {
        const list =  (appliesTo as Record<string, unknown>)[key]
        if (list === undefined) continue
        if (!Array.isArray(list) || list.length === 0 || list.some((entry) => typeof entry !== 'string' || entry === '')) {
          throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 appliesTo.${key} 必须是非空字符串数组`)
        }
      }
    }

    const selection = item.selection
    if (selection !== undefined) {
      if (selection === null || typeof selection !== 'object' || Array.isArray(selection)) {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 selection 必须是 { noun, max? }，或不声明`)
      }
      const spec =  (selection as Record<string, unknown>)
      if (typeof spec.noun !== 'string' || spec.noun.trim() === '') {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 selection.noun 必须是非空字符串（「文件」「凭证」）`)
      }
      if (spec.max !== undefined) {
        if (!Number.isInteger(spec.max) ||  (spec.max as number) < 1 ||  (spec.max as number) > SELECTION_MAX) {
          throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 selection.max 必须是 1-${SELECTION_MAX} 的整数`)
        }
      }
    }

    const toolName = toolNameOf( (surface as Surface), prefix)
    if (toolNames.has(toolName)) {
      throw new AgenticError(500, 'bad-registry', `两个面派生出同一个工具名：${toolName}`)
    }
    toolNames.add(toolName)
  }
  return  (surfaces as Surface[])
}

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
 * 按 id 取一个面；没登记就拒绝 —— 助手不能凭空发明界面。
 */
export function surfaceOf(surfaces: Surface[], id: unknown): Surface {
  const key = typeof id === 'string' ? id.trim() : ''
  const surface = surfaces.find((item) => item.id === key)
  if (surface === undefined) {
    throw new AgenticError(
      400,
      CODES.unknownSurface,
      `没有登记「${key || '(空)'}」这个界面：${surfaces.map((item) => item.title).join('、')}`,
    )
  }
  return surface
}

/**
 * 界面 id → 模型工具名。
 * @param prefix 领域给的工具前缀
 */
export function toolNameOf(surface: Surface, prefix: string): string {
  return `${prefix}_ui_${surface.id.replace(/[.\-]/g, '_')}`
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

/**
 * 界面 → 模型工具的入参 schema。`draft` 的形状由登记派生，不手写。
 *
 * 草稿是「部分」语义：模型只填它确实知道的字段，所以 `draft` 的 schema 不设 required；
 * 提案必须给全的字段写在 `draft.required` 里，由 host 校验，不靠入参 schema 兜。
 */
export function parametersOf(surface: Surface): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const param of surface.params) {
    properties[param.name] = jsonSchemaOf(param)
    if (param.required === true) required.push(param.name)
  }
  if (surface.draft !== null) {
    const draftProperties: Record<string, unknown> = {}
    for (const field of surface.draft.fields) {
      draftProperties[field.name] = jsonSchemaOf(field)
    }
    properties.draft = {
      type: 'object',
      additionalProperties: false,
      description: '已知内容作为草稿推给界面（用户可以改）；给不出就整个省略。',
      properties: draftProperties,
    }
  }
  return { type: 'object', additionalProperties: false, properties, required }
}

/**
 * 界面 → 模型工具的描述：标题、意图、草稿口径与「由谁落锤」都从登记派生。
 */
export function describeSurface(surface: Surface): string {
  const draft =
    surface.draft === null
      ? '这个面不收草稿：不带 draft。'
      : '可以把已知内容作为草稿推过去（draft）：只填你确实知道的字段，用户可以改；给不出就整个省略。'
  const appliesTo = [
    surface.appliesTo?.taskTypes === undefined
      ? ''
      : `这个面只能用在 ${surface.appliesTo.taskTypes.join(' / ')} 类型的任务上：先让用户选中这类任务，再推草稿。`,
    surface.appliesTo?.objectTypes === undefined
      ? ''
      : `这个面只适用于 ${surface.appliesTo.objectTypes.join(' / ')} 对象。`,
  ].join('')
  return (
    `把「${surface.title}」这个界面转给用户。${surface.intent}` +
    '打开只做导航，不发任何业务写。' +
    draft +
    `落锤由用户自己按：${surface.lands}` +
    '用户在对话里说「确认」不等于他按了提交。' +
    appliesTo
  )
}

// 有配套查询的视图本身就返回摘要。这里不暴露当前会话可能无权使用的查询工具名。
function summaryHint(surface: Surface) {
  return surface.queryTool
    ? '此工具同时打开视图并返回文字摘要 summary。需要图文时只调用此工具一次，直接用摘要回答，不要另行查询。'
    : ''
}

/**
 * 全部界面 → 模型工具规格（宿主按它注册工具）。
 */
export function uiToolSpecs(surfaces: Surface[], prefix: string, mode: 'page' | 'workflow' = 'workflow'): { name: string, surface: Surface, description: string, parameters: Record<string, unknown> }[] {
  return surfaces.map((surface) => ({
    name: toolNameOf(surface, prefix),
    surface,
    description: (mode === 'page' ? `打开「${surface.title}」。${surface.intent}` : describeSurface(surface)) + summaryHint(surface),
    parameters: parametersOf(surface),
  }))
}

/**
 * 全部界面 → 通用提示段：界面即工具、草稿口径、落锤纪律。
 *
 * 业务自己的提示段由领域另给一段；框架只管从登记派生的这一段，避免两处各写一遍。
 */
export function surfacePromptSection(surfaces: Surface[], prefix: string, mode: 'page' | 'workflow' = 'workflow'): { name: string, order: number, text: () => string } {
  const specs = uiToolSpecs(surfaces, prefix, mode)
  const list = specs.map(({ name, surface }) => `  - ${name}：${surface.title}——${surface.intent}${summaryHint(surface)}`)
  if (mode === 'page') {
    return {
      name: `${prefix}:surfaces`,
      order: 9000,
      text: () => [
        '### 可打开的只读界面',
        '- 按用户意图选择一个界面。缺少必填参数时先询问用户。',
        ...list,
        '- 工具成功只表示已发送导航请求。未接入的界面请如实说明。',
      ].join('\n'),
    }
  }
  return {
    name: `${prefix}:surfaces`,
    order: 9000,
    text: () =>
      [
        '### 把任务转给 UI（界面即工具）',
        '- 用户要填/提交某个表单、或要看已有标准界面的东西时，把任务转给已登记的那个界面：',
        '  不要在对话里描述操作步骤，也不要自己画表格代替界面。',
        '- 每个登记过的界面是一个工具，按用户的话挑一个：',
        ...list,
        '- 不带 draft 就是打开（只导航，不发业务写）；带上 draft 就是把已知内容作为草稿推过去',
        '  （零业务写，用户可以改）。草稿只填你确实知道的部分，缺的信息先问，不要猜。',
        '- 落锤永远由用户自己按；他在对话里说「确认」「就这样提交」不等于他按了提交。',
        '- 没有登记的界面如实说没接入，不要假装能办，也不要在对话里替它编操作步骤。',
      ].join('\n'),
  }
}

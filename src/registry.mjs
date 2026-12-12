// @ts-check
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
import { AgenticError, CODES } from './protocol.mjs'

/**
 * @typedef {'string'|'integer'|'boolean'|'array'|'object'} FieldType
 *
 * @typedef {{
 *   name: string,
 *   type: FieldType,
 *   description: string,
 *   required?: boolean,
 *   enum?: (string|number)[],
 *   maxLength?: number,
 *   pattern?: string,
 *   items?: FieldSpec,
 *   fields?: FieldSpec[],
 * }} FieldSpec
 *
 * 字段声明的附属项按类型解释：
 * - `required` 只在整单语义（`cleanDraft(..., 'whole')`）下强制；草稿的必填写在 `draft.required`。
 * - `enum` / `maxLength` / `pattern` 只适用于 string 与 integer（`maxLength`、`pattern` 仅 string）。
 * - `items` 仅 array；`fields` 仅 object，且同样按白名单清洗。
 *
 * @typedef {'form'|'view'|'panel'|'editor'} SurfaceKind
 * @typedef {'task'|'page'|'object'} SurfaceScope
 *
 * @typedef {{
 *   noun: string,
 *   max?: number,
 * }} SurfaceSelection
 *
 * @typedef {{
 *   id: string,
 *   title: string,
 *   intent: string,
 *   kind: SurfaceKind,
 *   scope: SurfaceScope,
 *   appliesTo?: { objectTypes?: string[], taskTypes?: string[] },
 *   params: FieldSpec[],
 *   draft: null | { fields: FieldSpec[], required?: string[] },
 *   selection?: SurfaceSelection,
 *   lands: string,
 * }} Surface
 *
 * `scope` 决定导航作用域：`task` 要会话已绑定任务，`page` 不依赖任务，`object` 按参数定位对象。
 * `draft` 为 null 表示只导航、不收草稿。
 * `selection` 可选：声明这个面允许人把条目「添加到对话」——`noun` 是条目类别词（给 prompt 段用），
 * `max` 是上限。没声明的面不可选，选了也到不了会话。
 */

const FIELD_TYPES = /** @type {const} */ (['string', 'integer', 'boolean', 'array', 'object'])
const SURFACE_KINDS = /** @type {const} */ (['form', 'view', 'panel', 'editor'])
const SURFACE_SCOPES = /** @type {const} */ (['task', 'page', 'object'])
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
 * @param {unknown} surfaces
 * @param {string} [prefix] 工具名前缀；给定时一并校验派生工具名唯一
 * @returns {Surface[]}
 */
export function validateRegistry(surfaces, prefix = 'ui') {
  if (!Array.isArray(surfaces) || surfaces.length === 0) {
    throw new AgenticError(500, 'bad-registry', '界面登记必须是非空数组')
  }
  /** @type {Set<string>} */
  const ids = new Set()
  /** @type {Set<string>} */
  const toolNames = new Set()
  for (const surface of surfaces) {
    if (surface === null || typeof surface !== 'object') {
      throw new AgenticError(500, 'bad-registry', '登记条目必须是对象')
    }
    const item = /** @type {Record<string, unknown>} */ (surface)
    const id = typeof item.id === 'string' ? item.id : ''
    if (!SURFACE_ID_RE.test(id)) {
      throw new AgenticError(500, 'bad-registry', `界面 id 不合法（只允许小写字母开头的点/下划线/连字符分段）：${String(item.id)}`)
    }
    if (ids.has(id)) throw new AgenticError(500, 'bad-registry', `界面 id 重复：${id}`)
    ids.add(id)

    for (const key of /** @type {const} */ (['title', 'intent', 'lands'])) {
      const value = item[key]
      if (typeof value !== 'string' || value.trim() === '') {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 ${key} 必须是非空字符串`)
      }
    }
    if (!SURFACE_KINDS.includes(/** @type {SurfaceKind} */ (item.kind))) {
      throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 kind 必须是 ${SURFACE_KINDS.join(' / ')}`)
    }
    if (!SURFACE_SCOPES.includes(/** @type {SurfaceScope} */ (item.scope))) {
      throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 scope 必须是 ${SURFACE_SCOPES.join(' / ')}`)
    }

    validateFieldList(item.params, `界面 ${id} 的 params`)
    const draft = item.draft
    if (draft !== null) {
      if (draft === undefined || typeof draft !== 'object' || Array.isArray(draft)) {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 draft 必须是 null 或 { fields, required? }`)
      }
      const spec = /** @type {{ fields?: unknown, required?: unknown }} */ (draft)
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
      for (const key of /** @type {const} */ (['objectTypes', 'taskTypes'])) {
        const list = /** @type {Record<string, unknown>} */ (appliesTo)[key]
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
      const spec = /** @type {Record<string, unknown>} */ (selection)
      if (typeof spec.noun !== 'string' || spec.noun.trim() === '') {
        throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 selection.noun 必须是非空字符串（「文件」「凭证」）`)
      }
      if (spec.max !== undefined) {
        if (!Number.isInteger(spec.max) || /** @type {number} */ (spec.max) < 1 || /** @type {number} */ (spec.max) > SELECTION_MAX) {
          throw new AgenticError(500, 'bad-registry', `界面 ${id} 的 selection.max 必须是 1-${SELECTION_MAX} 的整数`)
        }
      }
    }

    const toolName = toolNameOf(/** @type {Surface} */ (surface), prefix)
    if (toolNames.has(toolName)) {
      throw new AgenticError(500, 'bad-registry', `两个面派生出同一个工具名：${toolName}`)
    }
    toolNames.add(toolName)
  }
  return /** @type {Surface[]} */ (surfaces)
}

/**
 * 校验一组字段声明：字段名合法且不重复，类型与附属声明自洽。
 * @param {unknown} fields
 * @param {string} where 出错时说明是哪一组
 * @returns {FieldSpec[]}
 */
export function validateFieldList(fields, where) {
  if (!Array.isArray(fields)) {
    throw new AgenticError(500, 'bad-registry', `${where} 必须是数组`)
  }
  /** @type {Set<string>} */
  const names = new Set()
  for (const field of fields) {
    validateFieldSpec(field, where)
    const name = /** @type {FieldSpec} */ (field).name
    if (names.has(name)) throw new AgenticError(500, 'bad-registry', `${where} 里的字段名重复：${name}`)
    names.add(name)
  }
  return /** @type {FieldSpec[]} */ (fields)
}

/**
 * 校验一个字段声明。
 * @param {unknown} field
 * @param {string} where
 * @returns {void}
 */
export function validateFieldSpec(field, where) {
  if (field === null || typeof field !== 'object' || Array.isArray(field)) {
    throw new AgenticError(500, 'bad-registry', `${where} 里的字段必须是对象`)
  }
  const spec = /** @type {Record<string, unknown>} */ (field)
  const name = typeof spec.name === 'string' ? spec.name : ''
  if (!FIELD_NAME_RE.test(name)) {
    throw new AgenticError(500, 'bad-registry', `${where} 里的字段名不合法：${String(spec.name)}`)
  }
  const at = `${where} 的字段 ${name}`
  if (typeof spec.description !== 'string' || spec.description.trim() === '') {
    throw new AgenticError(500, 'bad-registry', `${at} 必须有 description`)
  }
  if (!FIELD_TYPES.includes(/** @type {FieldType} */ (spec.type))) {
    throw new AgenticError(500, 'bad-registry', `${at} 的 type 必须是 ${FIELD_TYPES.join(' / ')}`)
  }
  if (spec.enum !== undefined) {
    if (!Array.isArray(spec.enum) || spec.enum.length === 0) {
      throw new AgenticError(500, 'bad-registry', `${at} 的 enum 必须是非空数组`)
    }
    if (spec.enum.some((entry) => typeof entry !== 'string' && typeof entry !== 'number')) {
      throw new AgenticError(500, 'bad-registry', `${at} 的 enum 只能是字符串或数字`)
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
 * @param {Surface[]} surfaces
 * @param {unknown} id
 * @returns {Surface}
 */
export function surfaceOf(surfaces, id) {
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
 * @param {Surface} surface
 * @param {string} prefix 领域给的工具前缀
 * @returns {string}
 */
export function toolNameOf(surface, prefix) {
  return `${prefix}_ui_${surface.id.replace(/[.\-]/g, '_')}`
}

/**
 * 字段声明 → JSON Schema 片段（模型工具入参用）。
 * @param {FieldSpec} field
 * @returns {Record<string, unknown>}
 */
export function jsonSchemaOf(field) {
  /** @type {Record<string, unknown>} */
  const schema = { type: field.type === 'integer' ? 'integer' : field.type, description: field.description }
  if (field.enum !== undefined) schema.enum = field.enum
  if (field.maxLength !== undefined) schema.maxLength = field.maxLength
  if (field.pattern !== undefined) schema.pattern = field.pattern
  if (field.type === 'array' && field.items !== undefined) schema.items = jsonSchemaOf(field.items)
  if (field.type === 'object' && field.fields !== undefined) {
    /** @type {Record<string, unknown>} */
    const properties = {}
    /** @type {string[]} */
    const required = []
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
 * @param {Surface} surface
 * @returns {Record<string, unknown>}
 */
export function parametersOf(surface) {
  /** @type {Record<string, unknown>} */
  const properties = {}
  /** @type {string[]} */
  const required = []
  for (const param of surface.params) {
    properties[param.name] = jsonSchemaOf(param)
    if (param.required === true) required.push(param.name)
  }
  if (surface.draft !== null) {
    /** @type {Record<string, unknown>} */
    const draftProperties = {}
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
 * @param {Surface} surface
 * @returns {string}
 */
export function describeSurface(surface) {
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

/**
 * 全部界面 → 模型工具规格（宿主按它注册工具）。
 * @param {Surface[]} surfaces
 * @param {string} prefix
 * @returns {{ name: string, surface: Surface, description: string, parameters: Record<string, unknown> }[]}
 */
export function uiToolSpecs(surfaces, prefix) {
  return surfaces.map((surface) => ({
    name: toolNameOf(surface, prefix),
    surface,
    description: describeSurface(surface),
    parameters: parametersOf(surface),
  }))
}

/**
 * 全部界面 → 通用提示段：界面即工具、草稿口径、落锤纪律。
 *
 * 业务自己的提示段由领域另给一段；框架只管从登记派生的这一段，避免两处各写一遍。
 * @param {Surface[]} surfaces
 * @param {string} prefix
 * @returns {{ name: string, order: number, text: () => string }}
 */
export function surfacePromptSection(surfaces, prefix) {
  const specs = uiToolSpecs(surfaces, prefix)
  return {
    name: `${prefix}:surfaces`,
    order: 9000,
    text: () =>
      [
        '### 把任务转给 UI（界面即工具）',
        '- 用户要填/提交某个表单、或要看已有标准界面的东西时，把任务转给已登记的那个界面：',
        '  不要在对话里描述操作步骤，也不要自己画表格代替界面。',
        '- 每个登记过的界面是一个工具，按用户的话挑一个：',
        ...specs.map((spec) => `  - ${spec.name}：${spec.surface.title}——${spec.surface.intent}`),
        '- 不带 draft 就是打开（只导航，不发业务写）；带上 draft 就是把已知内容作为草稿推过去',
        '  （零业务写，用户可以改）。草稿只填你确实知道的部分，缺的信息先问，不要猜。',
        '- 落锤永远由用户自己按；他在对话里说「确认」「就这样提交」不等于他按了提交。',
        '- 没有登记的界面如实说没接入，不要假装能办，也不要在对话里替它编操作步骤。',
      ].join('\n'),
  }
}

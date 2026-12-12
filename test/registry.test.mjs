// @ts-check
/**
 * 界面登记与派生的契约测试。
 *
 * 登记是唯一来源：工具名、入参 schema、工具描述与提示段都从这里派生。
 * 所以这里既测「登记写错要在装配期就报错」，也测「派生结果与登记逐字对应」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AgenticError,
  CODES,
  describeSurface,
  jsonSchemaOf,
  parametersOf,
  surfaceOf,
  surfacePromptSection,
  toolNameOf,
  uiToolSpecs,
  validateFieldSpec,
  validateRegistry,
} from '../src/index.mjs'

/**
 * 一份合法的登记条目；每个用例只改一处，便于定位是哪条规则被破坏。
 * @param {Record<string, any>} [overrides]
 */
function surface(overrides = {}) {
  return {
    id: 'demo.form',
    title: '示例表单',
    intent: '把任务转给示例表单。',
    kind: 'form',
    scope: 'task',
    params: [{ name: 'thingId', type: 'string', description: '对象号', required: true }],
    draft: {
      fields: [{ name: 'note', type: 'string', description: '备注', maxLength: 10 }],
      required: ['note'],
    },
    lands: '用户按「提交」才落库',
    ...overrides,
  }
}

/**
 * @param {unknown} registry
 * @param {string} [prefix]
 */
function expectRejected(registry, prefix) {
  try {
    validateRegistry(registry, prefix)
  } catch (error) {
    assert.equal(error instanceof AgenticError, true, `应抛 AgenticError，实际 ${String(error)}`)
    assert.equal(/** @type {AgenticError} */ (error).status, 500)
    assert.equal(/** @type {AgenticError} */ (error).code, 'bad-registry')
    return /** @type {AgenticError} */ (error)
  }
  throw new Error('登记写错了却通过了校验')
}

test('合法登记原样通过', () => {
  const registry = [surface()]
  assert.equal(validateRegistry(registry, 'demo'), registry)
})

test('登记必须是非空数组', () => {
  expectRejected([])
  expectRejected(null)
  expectRejected({ id: 'demo.form' })
})

test('界面 id 只允许小写字母开头的点/下划线/连字符分段', () => {
  expectRejected([surface({ id: 'Demo.form' })])
  expectRejected([surface({ id: '.demo' })])
  expectRejected([surface({ id: 'demo..form' })])
  expectRejected([surface({ id: 'demo form' })])
})

test('界面 id 不重复', () => {
  const error = expectRejected([surface(), surface()])
  assert.match(error.message, /重复/)
})

test('两个面派生出同一个工具名要在装配期拒绝', () => {
  // 点与连字符都会被替换成下划线：id 不同但工具名相同，会让模型面与 host 校验分叉
  const error = expectRejected([surface({ id: 'demo.a-b' }), surface({ id: 'demo.a_b' })], 'demo')
  assert.match(error.message, /同一个工具名/)
})

test('title / intent / lands 必须是非空字符串', () => {
  for (const key of ['title', 'intent', 'lands']) {
    expectRejected([surface({ [key]: '' })])
    expectRejected([surface({ [key]: 42 })])
  }
})

test('kind 与 scope 必须是登记允许的取值', () => {
  expectRejected([surface({ kind: 'widget' })])
  expectRejected([surface({ scope: 'global' })])
})

test('params 必须是字段声明数组', () => {
  expectRejected([surface({ params: null })])
  expectRejected([surface({ params: {} })])
})

test('draft 必须是 null 或 { fields, required? }', () => {
  expectRejected([surface({ draft: 'note' })])
  expectRejected([surface({ draft: [] })])
  expectRejected([surface({ draft: { required: ['note'] } })])
})

test('draft.required 只能引用已声明的字段', () => {
  const error = expectRejected([surface({ draft: { fields: [], required: ['note'] } })])
  assert.match(error.message, /未声明的字段/)
})

test('appliesTo 必须是非空字符串数组', () => {
  expectRejected([surface({ appliesTo: 'ticket' })])
  expectRejected([surface({ appliesTo: { objectTypes: [] } })])
  expectRejected([surface({ appliesTo: { taskTypes: [1] } })])
  assert.equal(validateRegistry([surface({ appliesTo: { objectTypes: ['ticket'] } })], 'demo').length, 1)
})

test('字段名合法且不重复', () => {
  expectRejected([surface({ params: [{ name: '1st', type: 'string', description: 'x' }] })])
  expectRejected([surface({ params: [{ name: '中文字段', type: 'string', description: 'x' }] })])
  const duplicated = [
    { name: 'thingId', type: 'string', description: 'a' },
    { name: 'thingId', type: 'string', description: 'b' },
  ]
  const error = expectRejected([surface({ params: duplicated })])
  assert.match(error.message, /字段名重复/)
})

test('字段必须有 description 与合法 type', () => {
  expectRejected([surface({ params: [{ name: 'thingId', type: 'string' }] })])
  expectRejected([surface({ params: [{ name: 'thingId', type: 'text', description: 'x' }] })])
})

test('enum / maxLength / pattern 只在类型对的时候允许', () => {
  expectRejected([surface({ params: [{ name: 'n', type: 'string', description: 'x', enum: [] }] })])
  expectRejected([surface({ params: [{ name: 'n', type: 'string', description: 'x', enum: [{}] }] })])
  expectRejected([surface({ params: [{ name: 'n', type: 'integer', description: 'x', maxLength: 3 }] })])
  expectRejected([surface({ params: [{ name: 'n', type: 'integer', description: 'x', pattern: '^a$' }] })])
  expectRejected([surface({ params: [{ name: 'n', type: 'string', description: 'x', pattern: '(' }] })])
  expectRejected([surface({ params: [{ name: 'n', type: 'string', description: 'x', maxLength: 0 }] })])
})

test('array 必须声明 items，object 必须声明非空 fields；反过来不行', () => {
  expectRejected([surface({ params: [{ name: 'list', type: 'array', description: 'x' }] })])
  expectRejected([surface({ params: [{ name: 'bag', type: 'object', description: 'x' }] })])
  expectRejected([surface({ params: [{ name: 'bag', type: 'object', description: 'x', fields: [] }] })])
  expectRejected([surface({ params: [{ name: 'n', type: 'string', description: 'x', items: { name: 'i', type: 'string', description: 'y' } }] })])
  expectRejected([surface({ params: [{ name: 'n', type: 'string', description: 'x', fields: [{ name: 'i', type: 'string', description: 'y' }] }] })])
})

test('嵌套字段同样按声明校验', () => {
  assert.throws(
    () =>
      validateFieldSpec(
        { name: 'list', type: 'array', description: 'x', items: { name: 'item', type: 'object', description: 'y' } },
        '测试',
      ),
    (error) => /** @type {AgenticError} */ (error).code === 'bad-registry',
  )
})

test('界面 id → 模型工具名：点与连字符换成下划线', () => {
  assert.equal(toolNameOf(/** @type {any} */ ({ id: 'ticket.triage' }), 'hello'), 'hello_ui_ticket_triage')
  assert.equal(toolNameOf(/** @type {any} */ ({ id: 'a-b.c' }), 'x'), 'x_ui_a_b_c')
})

test('模型工具入参从登记派生：params 必填进 required，草稿不设 required', () => {
  const schema = parametersOf(/** @type {any} */ (surface()))
  assert.equal(schema.type, 'object')
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.required, ['thingId'])
  assert.deepEqual(Object.keys(/** @type {any} */ (schema.properties)), ['thingId', 'draft'])
  const draft = /** @type {any} */ (schema.properties).draft
  assert.equal(draft.additionalProperties, false)
  assert.deepEqual(Object.keys(draft.properties), ['note'])
  assert.equal(draft.required, undefined, '草稿是「部分」语义：入参 schema 不设必填')
})

test('不收草稿的面不派生 draft 入参', () => {
  const schema = parametersOf(/** @type {any} */ (surface({ draft: null })))
  assert.deepEqual(Object.keys(/** @type {any} */ (schema.properties)), ['thingId'])
})

test('工具描述写清打开只导航、草稿口径与「由谁落锤」', () => {
  const withDraft = describeSurface(/** @type {any} */ (surface()))
  assert.match(withDraft, /打开只做导航/)
  assert.match(withDraft, /不发起任何业务写|不发任何业务写/)
  assert.match(withDraft, /落锤由用户自己按/)
  assert.match(withDraft, /用户按「提交」才落库/)
  assert.match(withDraft, /不等于他按了提交/)

  const noDraft = describeSurface(/** @type {any} */ (surface({ draft: null })))
  assert.match(noDraft, /不收草稿/)

  const scoped = describeSurface(/** @type {any} */ (surface({ appliesTo: { taskTypes: ['demo.triage'], objectTypes: ['demo'] } })))
  assert.match(scoped, /demo\.triage/)
  assert.match(scoped, /demo 对象/)
})

test('全部界面派生工具规格，一一对应', () => {
  const registry = [surface(), surface({ id: 'demo.view', kind: 'view', scope: 'page', draft: null })]
  const specs = uiToolSpecs(/** @type {any} */ (registry), 'demo')
  assert.deepEqual(
    specs.map((spec) => spec.name),
    ['demo_ui_demo_form', 'demo_ui_demo_view'],
  )
  assert.deepEqual(
    specs.map((spec) => spec.surface.id),
    ['demo.form', 'demo.view'],
  )
})

test('提示段列出每个界面工具，并写明落锤纪律', () => {
  const registry = [surface(), surface({ id: 'demo.view', kind: 'view', scope: 'page', draft: null })]
  const section = surfacePromptSection(/** @type {any} */ (registry), 'demo')
  assert.equal(section.name, 'demo:surfaces')
  assert.equal(section.order, 9000)
  const text = section.text()
  assert.match(text, /demo_ui_demo_form/)
  assert.match(text, /demo_ui_demo_view/)
  assert.match(text, /落锤永远由用户自己按/)
  assert.match(text, /没有登记的界面如实说没接入/)
})

test('没登记的面一律拒绝：助手不能凭空发明界面', () => {
  const registry = /** @type {any} */ ([surface()])
  assert.equal(surfaceOf(registry, 'demo.form'), registry[0])
  for (const id of ['demo.other', '', null, undefined, 42]) {
    assert.throws(
      () => surfaceOf(registry, id),
      (error) =>
        /** @type {AgenticError} */ (error).status === 400 &&
        /** @type {AgenticError} */ (error).code === CODES.unknownSurface,
    )
  }
})

test('对象字段的 JSON Schema 不许加字段，子必填进 required', () => {
  const schema = jsonSchemaOf(
    /** @type {any} */ ({
      name: 'watcher',
      type: 'object',
      description: '关注人',
      fields: [
        { name: 'employeeId', type: 'string', description: '工号', required: true },
        { name: 'notify', type: 'boolean', description: '是否通知' },
      ],
    }),
  )
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.required, ['employeeId'])
  assert.deepEqual(Object.keys(/** @type {any} */ (schema.properties)), ['employeeId', 'notify'])
})

test('selection 声明：noun 必填，max 是 1-50 的整数；写错在装配期就报', () => {
  // 1. 合法的两种：只声明 noun（用缺省上限）、noun + max
  assert.doesNotThrow(() => validateRegistry([surface({ selection: { noun: '凭证' } })]))
  assert.doesNotThrow(() => validateRegistry([surface({ selection: { noun: '文件', max: 20 } })]))

  // 2. 写错的六种：不是对象、noun 为空、max 越界或非整数 —— 每种都应被拒绝
  expectRejected([surface({ selection: null })])
  expectRejected([surface({ selection: 'files' })])
  expectRejected([surface({ selection: { noun: '  ' } })])
  expectRejected([surface({ selection: { noun: '文件', max: 0 } })])
  expectRejected([surface({ selection: { noun: '文件', max: 51 } })])
  expectRejected([surface({ selection: { noun: '文件', max: 2.5 } })])
})

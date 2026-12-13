import test from 'node:test'
import assert from 'node:assert/strict'
import { AgenticError, validateFieldList, validateFieldSpec, jsonSchemaOf } from '../src/index.ts'

function expectRejected(fields: unknown[]) {
  let message = ''
  assert.throws(() => validateFieldList(fields, '样例'), (err: unknown) => {
    if (!(err instanceof AgenticError)) return false
    message = err.message
    return err.code === 'bad-registry'
  })
  return { message }
}

test('字段名合法且不重复', () => {
  expectRejected([{ name: '1st', type: 'string', description: 'x' }])
  expectRejected([{ name: '中文字段', type: 'string', description: 'x' }])
  const duplicated = [
    { name: 'thingId', type: 'string', description: 'a' },
    { name: 'thingId', type: 'string', description: 'b' },
  ]
  const error = expectRejected(duplicated)
  assert.match(error.message, /字段名重复/)
})

test('字段必须有 description 与合法 type', () => {
  expectRejected([{ name: 'thingId', type: 'string' }])
  expectRejected([{ name: 'thingId', type: 'text', description: 'x' }])
})

test('enum / maxLength / pattern 只在类型对的时候允许', () => {
  expectRejected([{ name: 'n', type: 'string', description: 'x', enum: [] }])
  expectRejected([{ name: 'n', type: 'string', description: 'x', enum: [{}] }])
  expectRejected([{ name: 'n', type: 'integer', description: 'x', maxLength: 3 }])
  expectRejected([{ name: 'n', type: 'integer', description: 'x', pattern: '^a$' }])
  expectRejected([{ name: 'n', type: 'string', description: 'x', pattern: '(' }])
  expectRejected([{ name: 'n', type: 'string', description: 'x', maxLength: 0 }])
})

test('array 必须声明 items，object 必须声明非空 fields；反过来不行', () => {
  expectRejected([{ name: 'list', type: 'array', description: 'x' }])
  expectRejected([{ name: 'bag', type: 'object', description: 'x' }])
  expectRejected([{ name: 'bag', type: 'object', description: 'x', fields: [] }])
  expectRejected([{ name: 'n', type: 'string', description: 'x', items: { name: 'i', type: 'string', description: 'y' } }])
  expectRejected([{ name: 'n', type: 'string', description: 'x', fields: [{ name: 'i', type: 'string', description: 'y' }] }])
})

test('嵌套字段同样按声明校验', () => {
  assert.throws(
    () =>
      validateFieldSpec(
        { name: 'list', type: 'array', description: 'x', items: { name: 'item', type: 'object', description: 'y' } },
        '测试',
      ),
    (error) =>  (error as AgenticError).code === 'bad-registry',
  )
})


test('对象字段只接受声明字段并保留必填约束', () => {
  const result = jsonSchemaOf({ name: 'person', type: 'object', description: '用户',
    fields: [{ name: 'id', type: 'string', required: true, description: '用户编号' }] })
  assert.deepEqual(result.required, ['id'])
  assert.equal(result.additionalProperties, false)
})

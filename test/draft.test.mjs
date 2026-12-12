// @ts-check
/**
 * 草稿与材料清洗的契约测试。
 *
 * 两种语义对「不合法」的处理相反，这里逐条钉住：
 * - `partial`（提案 / 导航预填）：丢一项、截断，绝不因为一个字段把整份建议挡在门外；
 * - `whole`（整单提交）：必填缺一不可，格式不合法直接拒绝。
 *
 * 声明外的键在两种语义下一律丢弃：模型与浏览器都不能替某个类型发明字段。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { AgenticError, CODES, cleanDraft, cleanValue, draftFieldNames } from '../src/index.mjs'

/** @type {import('../src/registry.mjs').FieldSpec[]} */
const FIELDS = [
  { name: 'title', type: 'string', description: '标题', required: true, maxLength: 5 },
  { name: 'kind', type: 'string', description: '类型', enum: ['a', 'b'] },
  { name: 'code', type: 'string', description: '编号', pattern: '^T-\\d+$' },
  { name: 'count', type: 'integer', description: '数量' },
  { name: 'flag', type: 'boolean', description: '开关' },
  {
    name: 'tags',
    type: 'array',
    description: '标签',
    items: { name: 'tag', type: 'string', description: '标签', maxLength: 3 },
  },
  {
    name: 'watcher',
    type: 'object',
    description: '关注人',
    fields: [
      { name: 'employeeId', type: 'string', description: '工号', required: true, pattern: '^E\\d{4}$' },
      { name: 'notify', type: 'boolean', description: '是否通知' },
    ],
  },
]

/**
 * @param {() => unknown} action
 * @param {number} status
 * @param {string} code
 * @returns {AgenticError}
 */
function expectRejected(action, status, code) {
  try {
    action()
  } catch (error) {
    assert.equal(error instanceof AgenticError, true, `应抛 AgenticError，实际 ${String(error)}`)
    const failure = /** @type {AgenticError} */ (error)
    assert.equal(failure.status, status)
    assert.equal(failure.code, code)
    return failure
  }
  throw new Error(`期望被拒 ${status} ${code}，实际通过了`)
}

test('提案：只保留声明过的键，值去掉首尾空白', () => {
  const clean = cleanDraft(FIELDS, { title: '  hi  ', kind: 'a', 发明字段: 'x' }, 'partial')
  assert.deepEqual(clean, { title: 'hi', kind: 'a' })
})

test('提案：空白与 null 不出现（没给就等于没给）', () => {
  assert.deepEqual(cleanDraft(FIELDS, { title: '   ', kind: null, count: undefined }, 'partial'), {})
})

test('提案：材料不是对象也照样返回空草稿，不抛错', () => {
  assert.deepEqual(cleanDraft(FIELDS, null, 'partial'), {})
  assert.deepEqual(cleanDraft(FIELDS, 'abc', 'partial'), {})
})

test('提案：超长截断，不因为长度把人挡在门外', () => {
  assert.deepEqual(cleanDraft(FIELDS, { title: 'abcdefgh' }, 'partial'), { title: 'abcde' })
})

test('提案：枚举与格式不合法的项被丢弃，其余字段照常保留', () => {
  const clean = cleanDraft(FIELDS, { title: 'ok', kind: 'c', code: 'X-1' }, 'partial')
  assert.deepEqual(clean, { title: 'ok' })
})

test('提案：类型不对的项被丢弃（整数必须是安全整数）', () => {
  assert.deepEqual(cleanDraft(FIELDS, { count: '3', flag: 'yes' }, 'partial'), {})
  assert.deepEqual(cleanDraft(FIELDS, { count: 1.5 }, 'partial'), {})
  assert.deepEqual(cleanDraft(FIELDS, { count: 3, flag: false }, 'partial'), { count: 3, flag: false })
})

test('提案：数组丢掉类型不对的元素，超长的元素截断', () => {
  assert.deepEqual(cleanDraft(FIELDS, { tags: ['ab', 1, 'cdef'] }, 'partial'), { tags: ['ab', 'cde'] })
  assert.deepEqual(cleanDraft(FIELDS, { tags: 'not-an-array' }, 'partial'), {})
})

test('提案：子对象递归清洗，清洗后为空就当没给', () => {
  assert.deepEqual(
    cleanDraft(FIELDS, { watcher: { employeeId: 'E1001', notify: true, 发明: 1 } }, 'partial'),
    { watcher: { employeeId: 'E1001', notify: true } },
  )
  assert.deepEqual(cleanDraft(FIELDS, { watcher: { notify: 'yes' } }, 'partial'), {})
  assert.deepEqual(cleanDraft(FIELDS, { watcher: { 发明: 1 } }, 'partial'), {})
})

test('提案：必须给全的字段由 options.required 声明，缺了拒绝', () => {
  const error = expectRejected(
    () => cleanDraft(FIELDS, { kind: 'a' }, 'partial', { required: ['title'] }),
    400,
    CODES.badDraft,
  )
  assert.match(error.message, /title 没给/)
})

test('提案：必须给全的字段给了但没通过清洗，同样拒绝并说明原因', () => {
  const error = expectRejected(
    () => cleanDraft(FIELDS, { title: 'ok', kind: 'c' }, 'partial', { required: ['title', 'kind'] }),
    400,
    CODES.badDraft,
  )
  assert.match(error.message, /kind 不合法/)
})

test('整单：必填缺一不可', () => {
  const error = expectRejected(() => cleanDraft(FIELDS, { kind: 'a' }, 'whole'), 400, CODES.badMaterial)
  assert.match(error.message, /title 必填/)
})

test('整单：格式不合法直接拒绝', () => {
  const error = expectRejected(() => cleanDraft(FIELDS, { title: 'ok', code: 'X-1' }, 'whole'), 400, CODES.badMaterial)
  assert.match(error.message, /code 不满足格式/)
})

test('整单：超长直接拒绝（落库的材料不允许悄悄少一项）', () => {
  const error = expectRejected(() => cleanDraft(FIELDS, { title: 'abcdef' }, 'whole'), 400, CODES.badMaterial)
  assert.match(error.message, /title 超过 5 个字符/)
})

test('整单：枚举不合法直接拒绝', () => {
  const error = expectRejected(() => cleanDraft(FIELDS, { title: 'ok', kind: 'c' }, 'whole'), 400, CODES.badMaterial)
  assert.match(error.message, /kind 只能是 a \/ b/)
})

test('整单：声明外的键同样丢弃', () => {
  assert.deepEqual(cleanDraft(FIELDS, { title: 'ok', 发明: 1 }, 'whole'), { title: 'ok' })
})

test('整单：材料必须是一个对象', () => {
  for (const raw of [null, 'abc', [], 42]) {
    expectRejected(() => cleanDraft(FIELDS, raw, 'whole'), 400, CODES.badDraft)
  }
})

test('整单：数组里的非法元素拒绝并指出第几项', () => {
  const error = expectRejected(
    () => cleanDraft(FIELDS, { title: 'ok', tags: ['ab', 1] }, 'whole'),
    400,
    CODES.badMaterial,
  )
  assert.match(error.message, /第 2 项/)
})

test('整单：子对象的必填同样强制', () => {
  const error = expectRejected(
    () => cleanDraft(FIELDS, { title: 'ok', watcher: { notify: true } }, 'whole'),
    400,
    CODES.badMaterial,
  )
  assert.match(error.message, /employeeId 必填/)
})

test('整单：子对象声明外的键同样丢弃', () => {
  assert.deepEqual(cleanDraft(FIELDS, { title: 'ok', watcher: { employeeId: 'E1001', 发明: 1 } }, 'whole'), {
    title: 'ok',
    watcher: { employeeId: 'E1001' },
  })
})

test('cleanValue 给出三种结局：present / absent / invalid', () => {
  const field = /** @type {import('../src/registry.mjs').FieldSpec} */ (FIELDS[1])
  assert.deepEqual(cleanValue(field, 'a', 'partial'), { present: true, value: 'a' })
  assert.deepEqual(cleanValue(field, '', 'partial'), { present: false, reason: 'absent' })
  assert.deepEqual(cleanValue(field, undefined, 'partial'), { present: false, reason: 'absent' })
  const invalid = cleanValue(field, 'c', 'partial')
  assert.equal(invalid.present, false)
  assert.equal(/** @type {any} */ (invalid).reason, 'invalid')
})

test('draftFieldNames 按声明顺序给出字段名', () => {
  assert.deepEqual(draftFieldNames(FIELDS), ['title', 'kind', 'code', 'count', 'flag', 'tags', 'watcher'])
})

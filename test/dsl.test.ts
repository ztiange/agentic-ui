import assert from 'node:assert/strict'
import test from 'node:test'
import { CODES, createRuntime, defineCapability, defineTool, integer, object, rows, string, strings, nullable, decimal, oneOf } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { defineRenderer } from '../src/client.ts'

const output = object({ city: string().required(), days: integer().min(1).max(7).required() })

async function setup() {
  const calls: unknown[] = []
  const events: any[] = []
  const port = createTestHostPort()
  const id = await port.session.create({ title: 'DSL', workspace: '' })
  const capability = defineCapability({
    id: 'demo',
    tools: [defineTool({
      id: 'test_ui_demo_forecast', description: '测试参数推导',
      surface: { kind: 'view', id: 'demo.forecast', rendererId: 'forecast', title: '预报', dataSchema: output },
      resolver: {
        input: object({
          city: string().required().maxLength(8).describe('城市'),
          days: integer().min(1).max(7).default(3).describe('天数'),
        }),
        output,
        async resolve(params) {
          calls.push(params)
          return { data: params.city === 'invalid' ? { ...params, days: 8 } : params }
        },
      },
      toAgent: ({ city }) => ({ city }),
    })],
  })
  const ui = createRuntime({
    applications: [{ id: 'demo', name: 'Demo', capabilities: [capability] }], namespace: 'test', host: port,
    identity: async () => ({ accountId: 'demo' }),
    onEvent: event => events.push(event),
  })
  const dispose = ui.mount()
  return { calls, events, ui, dispose, invoke: (args: Record<string, unknown>) => port.callTool('test_ui_demo_forecast', args, id) }
}

test('DSL 从同一份声明生成工具、默认值和 resolver 实参', async t => {
  const app = await setup()
  t.after(app.dispose)
  assert.deepEqual(app.ui.toolSpecs()[0].parameters, {
    type: 'object', additionalProperties: false, required: ['city'],
    properties: {
      city: { type: 'string', maxLength: 8, description: '城市' },
      days: { type: 'integer', minimum: 1, maximum: 7, default: 3, description: '天数' },
    },
  })
  for (const args of [{ city: ' 上海 ' }, { city: '上海', days: 7 }]) {
    const result = await app.invoke(args)
    assert.equal(result.data.surface, 'demo.forecast')
    assert.equal(app.events.at(-1).target.view, 'forecast')
    assert.deepEqual(app.events.at(-1).target.params, app.calls.at(-1))
  }
  assert.deepEqual(app.calls, [{ city: '上海', days: 3 }, { city: '上海', days: 7 }])
  assert.equal(app.events.length, 2)
})

test('DSL 拒绝缺参、越界、类型错误和多余字段，无取数或导航', async t => {
  const app = await setup()
  t.after(app.dispose)
  for (const args of [
    {}, { city: ' ' }, { city: 'too-long-city' }, { city: '上海', extra: 1 },
    ...[0, 8, 1.5, '2', null, false].map(days => ({ city: '上海', days })),
  ]) assert.equal((await app.invoke(args)).code, CODES.badDraft)
  assert.deepEqual(app.calls, [])
  assert.deepEqual(app.events, [])
})

test('解析结果越界时不发导航，客户端也拒绝形状错误的事件', async t => {
  const app = await setup()
  t.after(app.dispose)
  const result = await app.invoke({ city: 'invalid' })
  assert.equal(result.code, CODES.domainError)
  assert.match(result.message, /forecast.*days/)
  assert.equal(app.calls.length, 1)
  assert.deepEqual(app.events, [])
  const renderer = defineRenderer({ id: 'forecast', schema: output, component: ({ data }) => data.city })
  assert.throws(() => renderer.render({
    sessionId: 'session', surface: 'demo.forecast', target: { params: { city: '上海' } },
  }), /days/)
})

test('声明时拒绝错误范围、越界默认值和互斥设置', () => {
  assert.throws(() => object({ count: integer().min(3).max(1) }), /范围/)
  assert.throws(() => object({ count: integer().min(1).default(0) }), /count/)
  assert.throws(() => string().required().default('empty'), /必填/)
})

test('rows 严格校验长度和逐项契约，拒绝未声明字段与非法范围', () => {
  const row = { city: '上海', days: 3 }
  const table = object({ list: rows(output, 1, 2) })
  assert.deepEqual(table.parse({ list: [row] }), { list: [row] })
  for (const list of [[], [row, row, row], [row, { ...row, extra: 1 }], [null], [row, { city: '北京' }]]) {
    assert.throws(() => table.parse({ list }))
  }
  assert.throws(() => object({ list: rows(output, 2, 1) }), /数组长度范围/)
})

test('模型投影只保留显式选择的字段', async t => {
  const app = await setup()
  t.after(app.dispose)
  const result = await app.invoke({ city: '上海' })
  assert.equal(result.data.city, '上海')
  assert.equal(result.data.days, undefined)
  assert.equal(result.data.target, undefined)
})

test('字符串数组、可空小数与枚举在浏览器和服务端共用严格契约', () => {
  const schema = object({
    price: nullable(decimal()), type: oneOf('a', 'b').required(),
    symbols: strings(string().maxLength(3)),
  })
  const sample = { price: null, type: 'a', symbols: ['abc'] }
  assert.deepEqual(schema.parse(sample), sample)
  assert.equal(schema.parse({ price: -2.25, type: 'b' }).price, -2.25)
  for (const bad of [
    { type: 'a' }, { ...sample, type: 'c' },
    ...[NaN, Infinity, '1.2', undefined].map(price => ({ ...sample, price })),
    ...[['abcd'], [2], ['  '], [null], 'abc'].map(symbols => ({ ...sample, symbols })),
  ]) assert.throws(() => schema.parse(bad))
})

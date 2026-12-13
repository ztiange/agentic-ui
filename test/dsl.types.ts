/** npm run typecheck 必须同时验证正常推导和以下错误。 */
import { defineTool, integer, object, rows, string, strings, oneOf, nullable, decimal } from '../src/index.ts'
import { defineRenderer } from '../src/client.ts'

const output = object({ message: string().required(), count: integer().required() })
const common = { id: 'demo', description: '示例', toAgent: () => ({}) }
defineTool({
  ...common,
  resolver: {
    input: object({ city: string().required(), days: integer().default(7), note: string() }),
    output,
    resolve({ city, days, note }) {
      // @ts-expect-error 缺省值不改变字段类型
      days.toUpperCase()
      // @ts-expect-error 非必填字段需要处理 undefined
      note.toUpperCase()
      return { data: { message: city.toUpperCase(), count: days + 1 } }
    },
  },
})
defineTool({
  ...common, resolver: {
    input: object({}), output,
    // @ts-expect-error 输出中的 count 必须是数字
    resolve: () => ({ data: { message: 'ok', count: '1' } }),
  },
})
defineRenderer({
  id: 'demo',
  schema: output,
  component({ data }) {
    // @ts-expect-error 组件不能使用契约外的字段
    data.unknown
    return data.message + data.count.toFixed()
  },
})
// @ts-expect-error 整数默认值不能是字符串
integer().default('7')
// @ts-expect-error 字符串不能设置数值下限
string().min(2)

defineTool({
  ...common, resolver: { input: object({}), output, resolve: () => ({ data: { message: 'ok', count: 1 } }) },
  // @ts-expect-error 模型投影只能读取真实返回字段
  toAgent: data => ({ extra: data.unknown }),
})
defineRenderer({
  id: 'table',
  schema: object({ list: rows(output) }),
  component({ data }) {
    // @ts-expect-error 数组项同样受输出契约约束
    data.list[0].count.toUpperCase()
    return data.list[0].message
  },
})

defineRenderer({
  id: 'samples',
  schema: object({ price: nullable(decimal()), kind: oneOf('file', 'dir').required(), symbols: strings() }),
  component({ data }) {
    // @ts-expect-error 缺失的行情值必须先判断 null
    data.price.toFixed(2)
    // @ts-expect-error 枚举字段只允许已声明的两个取值
    if (data.kind === 'other') return '未知'
    // @ts-expect-error 数组中不允许数字
    data.symbols?.push(1)
    return data.price?.toFixed(2) ?? '—'
  },
})

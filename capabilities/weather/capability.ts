import { defineCapability, defineTool, type Resolver } from '../../src/application.ts'
import { integer, object, string, type Infer } from '../../src/schema.ts'
import { describeDay, forecast, snapshot, type Request } from './schema.ts'
import { loadForecast } from './service.ts'

export default function createWeatherCapability({ load = loadForecast }: {
  load?: (request: Request) => Promise<unknown>
} = {}) {
  const resolver: Resolver<Request, Infer<typeof forecast>> = {
    input: object({
      city: string().required().maxLength(60).describe('请输入城市名，例如上海'),
      days: integer().min(1).max(7).default(7).describe('从当地今天开始，默认七天'),
    }),
    output: forecast,
    async resolve(input) {
      const result = snapshot.parse(await load(input))
      if (result.days.length !== input.days) throw new Error('预报天数不足')
      const first = Date.parse(result.days[0].date)
      for (const [index, item] of result.days.entries()) {
        if (!Number.isFinite(first) || new Date(first + index * 86400000).toISOString().slice(0, 10) !== item.date ||
            item.low > item.high) throw new Error('预报日期或温度异常')
      }
      const time = new Date(result.updatedAt).toLocaleString('zh-CN', { timeZone: result.timezone })
      if (!Number.isFinite(Date.parse(result.updatedAt))) throw new Error('预报更新时间无效')
      const summary = [`${result.city} · ${result.source} · 当地时间 ${time} 获取`, ...result.days.map(describeDay)].join('\n')
      return { data: { ...result, summary } }
    },
  }
  const toAgent = ({ summary }: Infer<typeof forecast>) => ({ summary })
  return defineCapability({
    id: 'weather',
    tools: [
      defineTool({ id: 'weather_query', resolver, toAgent,
        description: '仅需文字时查询城市未来 1–7 天的天气。缺少城市先询问。一次请求只查一次。' }),
      defineTool({
        id: 'greet_ui_weather_forecast', resolver, toAgent,
        description: '用户询问天气或未来走势时打开预报。缺少城市先询问。返回文字摘要 summary，只调用此工具一次，直接用摘要回答，已派发不代表用户已看到。',
        surface: { kind: 'view', id: 'weather.forecast', title: '天气预报', rendererId: 'weather.forecast',
          dataSchema: forecast, selection: { noun: '预报日期', max: 1 } },
      }),
    ],
  })
}

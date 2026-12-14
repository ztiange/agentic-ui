import { defineCapability, defineTool, type Resolver } from '../../src/application.ts'
import { integer, object, string, type Infer } from '../../src/schema.ts'
import { describeDay, forecast, snapshot, type Request } from './schema.ts'
import { loadForecast } from './service.ts'
import { weatherOpenUIProgram, weatherOpenUIPrompt } from './openui.ts'

export const weatherFilters = {
  days: {
    label: '预报范围',
    options: [1, 3, 5, 7].map(days => ({ label: days === 1 ? '今天' : `近 ${days} 天`, value: days })),
  },
} as const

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
        description: '仅在用户只需要文字结论、不需要打开或生成天气界面时使用。查询城市未来 1–7 天天气，缺少城市先询问，一次请求只查一次。' }),
      defineTool({
        id: 'greet_ui_weather_forecast', resolver, toAgent,
        description: '默认的天气预报界面工具。用户要“打开/看看/查看”某城市天气或未来 1–7 天预报，且没有明确提出图表、趋势、表格、指标、对比、可切换天数或自定义卡片时使用。缺少城市先询问，只调用一次，直接用摘要 summary 回答；已派发不代表用户已看到。用户明确要求可视化分析或定制布局时不要使用本工具。',
        surface: { kind: 'view', id: 'weather.forecast', title: '天气预报', rendererId: 'weather.forecast',
          dataSchema: forecast, selection: { noun: '预报日期', max: 1 } },
      }),
      defineTool({
        id: 'weather_openui_query', resolver, toAgent,
        description: '仅在用户明确要求在对话中生成可交互天气卡片时使用，例如要求趋势图、图表、表格、指标、对比、可切换预报范围、自定义布局，或点名生成天气卡片。普通的“打开/查看天气”不要使用此工具。缺少城市先询问；必须同时提交完整 card 程序；只读，只调用一次。',
        answer: {
          prompt: (_schema, mode) => weatherOpenUIPrompt(mode),
          demo: {
            title: 'OpenUI 天气预报',
            question: '上海未来一周天气怎么样？',
            program: weatherOpenUIProgram,
            args: { city: '上海', days: 7 },
          },
        },
        surface: {
          kind: 'view', id: 'weather.openui', title: '天气预报',
          renderer: { type: 'openui' }, placement: 'conversation',
          dataSchema: forecast, filters: weatherFilters,
        },
      }),
    ],
  })
}

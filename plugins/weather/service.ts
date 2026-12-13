import { fixtureForecast } from './fixture.ts'
import type { Request, Snapshot } from './schema.ts'

/** Open-Meteo WMO 代码。未知值报错，避免把缺失数据当成晴天。 */
function weather(code: number) {
  const groups: [number[], string, string][] = [
    [[0], '晴', 'sun'], [[1, 2], '晴间多云', 'partly'], [[3], '阴', 'cloud'],
    [[45, 48], '雾', 'fog'], [[51, 53, 55], '毛毛雨', 'rain'],
    [[56, 57, 66, 67], '冻雨', 'rain'], [[61], '小雨', 'rain'],
    [[63], '中雨', 'rain'], [[65], '大雨', 'rain'], [[80, 81, 82], '阵雨', 'rain'],
    [[71, 73, 75, 77, 85, 86], '降雪', 'snow'], [[95, 96, 99], '雷雨', 'storm'],
  ]
  const match = groups.find(([codes]) => codes.includes(code))
  if (!match) throw new Error('天气现象代码不可用')
  return { condition: match[1], icon: match[2] }
}

type Location = { latitude: number, longitude: number, name: string }
type Options = { fetchImpl?: typeof fetch, apiKey?: string, timeoutMs?: number, now?: () => number }

export async function openMeteo(input: Request, options: Options = {}): Promise<Snapshot> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 10000)
  const key = options.apiKey
  async function get(host: 'geocoding-api' | 'api', path: string, params: Record<string, string>) {
    const url = new URL(`https://${key ? 'customer-' : ''}${host}.open-meteo.com/v1/${path}`)
    url.search = new URLSearchParams(params).toString()
    if (key) url.searchParams.set('apikey', key)
    try {
      const response = await (options.fetchImpl ?? fetch)(url, { signal, redirect: 'error' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    } catch (error) {
      if (signal.aborted) throw new Error('天气查询超时，请稍后重试')
      const status = error instanceof Error && /^HTTP \d+$/.test(error.message) ? error.message : '连接或响应异常'
      throw new Error(`Open-Meteo ${path === 'search' ? '城市定位' : '预报查询'}失败（${status}）`)
    }
  }

  // 演示城市使用固定市中心坐标。其他城市先解析位置，每次仅请求一次预报。
  const city = input.city.replace(/市$/, '')
  const location: Location | undefined = city === '上海'
    ? { name: '上海', latitude: 31.23, longitude: 121.47 }
    : (await get('geocoding-api', 'search', { name: city, count: '1', language: 'zh' }))?.results?.[0]
  if (!location?.name || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) {
    throw new Error('未找到城市，请补充城市名和所在地区')
  }
  const fields = ['weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_probability_max', 'wind_speed_10m_max']
  const response = await get('api', 'forecast', {
    latitude: String(location.latitude), longitude: String(location.longitude),
    daily: fields.join(','), timezone: 'auto', forecast_days: String(input.days),
  })
  const daily = response?.daily
  if (!Array.isArray(daily?.time) || daily.time.length !== input.days || !response.timezone ||
      fields.some(field => !Array.isArray(daily[field]) || daily[field].length !== input.days || !daily[field].every(Number.isFinite))) {
    throw new Error('Open-Meteo 返回的预报数据不完整')
  }
  return {
    city: location.name, source: 'Open-Meteo', timezone: response.timezone,
    updatedAt: new Date((options.now ?? Date.now)()).toISOString(),
    days: daily.time.map((date: string, index: number) => ({
      date, ...weather(daily.weather_code[index]),
      high: Math.round(daily.temperature_2m_max[index]),
      low: Math.round(daily.temperature_2m_min[index]),
      rain: daily.precipitation_probability_max[index],
      wind: Math.round(daily.wind_speed_10m_max[index]),
    })),
  }
}

export async function loadForecast(request: Request) {
  switch (process.env.AGENTICUI_WEATHER_SOURCE ?? 'open-meteo') {
    case 'open-meteo': return openMeteo(request, { apiKey: process.env.AGENTICUI_WEATHER_API_KEY })
    case 'fixture': return fixtureForecast(request)
    default: throw new Error('未知天气数据源，请检查 AGENTICUI_WEATHER_SOURCE')
  }
}

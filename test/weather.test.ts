import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, createRuntime } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import createWeatherCapability from '../capabilities/weather/capability.ts'
import { fixtureForecast } from '../capabilities/weather/fixture.ts'
import { weatherOpenUIPrompt } from '../capabilities/weather/openui.ts'
import { openMeteo } from '../capabilities/weather/service.ts'
import { readSseEvent, withTimeout } from './support/hello.ts'
import type { Request } from '../capabilities/weather/schema.ts'

const view = 'greet_ui_weather_forecast'
const query = 'weather_query'
const city = '上海'
async function start(load: (input: Request) => Promise<unknown> = fixtureForecast) {
  const events: any[] = []
  const calls: Request[] = []
  const port = createTestHostPort({
    policyFor: id => id === 's-1' ? { tools: 'all' } : id === 's-2' ? { tools: [query] } : null,
  })
  const ui = createRuntime({
    namespace: 'greet', identity: async () => ({ accountId: 'demo' }), host: port,
    applications: [{ id: 'demo', name: 'Demo', capabilities: [createWeatherCapability({ load: input => { calls.push(input); return load(input) } })] }],
    onEvent: e => events.push(e),
  })
  const dispose = ui.mount()
  const [a, b, off] = await Promise.all(['A','B','普通'].map(title => port.session.create({ title, workspace: '' })))
  return { ui, port, dispose, calls, events, a, b, off }
}

test('天气图与纯文字按会话授权，各取数一次，只有图形路径发送导航', async t => {
  const { port, dispose, calls, events, a, b, off } = await start()
  t.after(dispose)
  assert.deepEqual(port.inspect.restricted(b), [query])
  assert.deepEqual(port.inspect.restricted(off), [])
  assert.equal(port.renderPrompt(off), '')
  assert.doesNotMatch(port.renderPrompt(b), /weather.forecast|天气预报/)
  assert.match(port.renderPrompt(a), /greet_ui_weather_forecast/)
  assert.equal((await port.callTool(view, { city }, b)).code, CODES.sessionForbidden)
  for (const name of [view, query]) {
    for (const args of [{}, { city: '   ' }, { city, days: 8 }, { city, days: 0 }]) {
      const result = await port.callTool(name, args, a)
      assert.equal(result.code, CODES.badDraft)
      if (!args.city) assert.match(result.message, /请输入城市名/)
    }
  }
  assert.equal(calls.length, 0)
  const result = await port.callTool(view, { city }, a)
  assert.equal(result.data.status, 'dispatched')
  assert.equal(result.data.target, undefined)
  assert.equal(events[0].sessionId, a)
  assert.equal(events[0].target.params.days.length, 7)
  assert.equal(events[0].target.params.summary, result.data.summary)
  assert.match(result.data.summary, /离线样例/)
  assert.equal((await port.callTool(query, { city }, b)).data.summary, result.data.summary)
  assert.deepEqual(calls, [{ city, days: 7 }, { city, days: 7 }])
  assert.equal(events.length, 1)
})

test('图文请求提示模型直接使用视图摘要，文字会话没有视图指引', async t => {
  const { ui, port, a, b, dispose } = await start()
  t.after(dispose)
  const hint = /只调用一次，直接用摘要 summary 回答/
  assert.match(ui.toolSpecs(a).find(tool => tool.name === view)!.description, hint)
  assert.match(port.renderPrompt(a), hint)
  assert.doesNotMatch(port.renderPrompt(b), hint)
  assert.doesNotMatch(ui.toolSpecs(b)[0].description, hint)
  const openui = ui.toolSpecs(a).find(tool => tool.name === 'weather_openui_query')!
  assert.match(ui.toolSpecs(a).find(tool => tool.name === view)!.description, /默认的天气预报界面工具/)
  assert.match(openui.description, /仅在用户明确要求/)
  assert.match(weatherOpenUIPrompt('chat'), /不作为选择本工具的依据/)
})

test('天气服务空数据、超时、错误字段和缺失日期均不导航', async t => {
  const sample = await fixtureForecast({ city, days: 7 })
  for (const load of [
    async () => ({ ...sample, days: [] }),
    async () => { throw new Error('天气查询超时') },
    async () => ({ ...sample, days: sample.days.map(day => ({ ...day, rain: 120 })) }),
    async () => ({ ...sample, days: sample.days.slice(1) }),
    async () => ({ ...sample, days: sample.days.map(day => ({ ...day, date: '2026-12-13' })) }),
  ]) {
    const app = await start(load)
    t.after(app.dispose)
    for (const name of [view, query]) {
      const result = await app.port.callTool(name, { city }, app.a)
      assert.equal(result.code, CODES.domainError)
      assert.ok(result.message)
    }
    assert.equal(app.events.length, 0)
  }
})

test('A 的查询延迟完成，B 的事件流不受影响，重连 A 后只消费一次引用', async t => {
  let release!: () => void
  let started!: () => void
  const loading = new Promise<void>(resolve => { started = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const { ui, a, b, calls, port, dispose } = await start(async input => {
    started()
    await gate
    return fixtureForecast(input)
  })
  const { url, close } = await port.listen()
  t.after(async () => { release(); await dispose(); await close() })

  async function subscribe(id: string) {
    const controller = new AbortController()
    const response = await fetch(url + ui.routes.events + '?protocol=4&sessionId=' + id, { signal: controller.signal })
    assert.equal(response.status, 200)
    const reader = response.body!.getReader()
    const state = { buffer: '' }
    return {
      next: () => withTimeout(readSseEvent(reader, state), 2000, '事件没有送达'),
      abort: () => controller.abort(),
    }
  }
  const first = await subscribe(a)
  const slow = port.callTool(view, { city }, a)
  await withTimeout(loading, 2000, '查询未启动')
  first.abort()
  const second = await subscribe(b)
  const again = await subscribe(a)
  release()
  const { data } = await slow
  const nav = await again.next()
  assert.equal(nav.sessionId, a)
  assert.equal(nav.commandId, data.commandId)
  const ack = ui.ackNavigation({ sessionId: a, commandId: data.commandId, status: 'unavailable' })
  assert.equal(ack.status, 'unavailable')
  assert.equal(ack.target.params?.summary, data.summary)
  assert.equal(calls.length, 1)

  const date = nav.target.params.days[1].date
  const selection = { surface: nav.surface, items: [{ id: date, label: city + date }] }
  assert.throws(() => ui.setSelection(b, selection), { code: CODES.sessionForbidden })
  ui.setSelection(a, selection)
  assert.equal((await again.next()).items[0].id, date)
  assert.equal(ui.selectionOf(b), null)
  const copy = ui.selectionOf(a)!
  copy.items[0].id = 'mutated'
  assert.equal(ui.selectionOf(a)?.items[0].id, date)
  for (let i = 0; i < 2; i++) assert.ok(ui.selectionSectionOf(a).includes(date))
  assert.ok(!port.renderPrompt(b).includes(date))
  assert.ok(port.renderPrompt(a).includes(date))
  assert.ok(!port.renderPrompt(a).includes(date))
  assert.equal((await again.next()).removed, true)
  assert.equal(ui.selectionOf(a), null)
  // B 主动清空产生一个标记。其前不应收到 A 的任何事件。
  ui.setSelection(b, { items: [] })
  const marker = await second.next()
  assert.equal(marker.sessionId, b)
  assert.equal(marker.kind, 'selection-changed')
  second.abort()
  again.abort()
})

const daily = {
  time: ['2026-12-13'], weather_code: [61],
  temperature_2m_max: [5.6], temperature_2m_min: [-3.9],
  precipitation_probability_max: [70], wind_speed_10m_max: [15.1],
}

test('Open-Meteo 解析城市和预报，上海只发一个预报请求', async () => {
  const urls: URL[] = []
  const fetchImpl: typeof fetch = async url => {
    const request = new URL(String(url))
    urls.push(request)
    return Response.json(request.pathname.endsWith('/search')
      ? { results: [{ name: '北京', latitude: 39.9, longitude: 116.4 }] }
      : { timezone: 'Asia/Shanghai', daily })
  }
  const result = await openMeteo({ city: '上海市', days: 1 }, { fetchImpl, now: () => 0 })
  assert.equal(urls.length, 1)
  assert.equal(urls[0].searchParams.get('forecast_days'), '1')
  assert.equal(result.updatedAt, '1970-01-01T00:00:00.000Z')
  assert.deepEqual(result.days[0], {
    date: '2026-12-13', condition: '小雨', icon: 'rain', high: 6, low: -4, rain: 70, wind: 15,
  })
  const other = await openMeteo({ city: '北京', days: 1 }, { fetchImpl })
  assert.equal(other.city, '北京')
  assert.equal(urls[1].searchParams.get('name'), '北京')
  assert.equal(urls[2].searchParams.get('latitude'), '39.9')
  assert.equal(urls.length, 3)
})

test('Open-Meteo 无结果、数据缺失、限流、超时和连接错误都明确失败，不回显凭据', async () => {
  const input = { city, days: 1 }
  await assert.rejects(openMeteo({ ...input, city: '未知' }, { fetchImpl: async () => Response.json({}) }), /未找到城市/)
  await assert.rejects(openMeteo(input, {
    fetchImpl: async () => Response.json({ timezone: 'Asia/Shanghai', daily: { ...daily, weather_code: [null] } }),
  }), /不完整/)
  await assert.rejects(openMeteo(input, { fetchImpl: async () => new Response(null, { status: 429 }) }), /HTTP 429/)
  await assert.rejects(openMeteo(input, {
    apiKey: 'secret-example', fetchImpl: async url => { throw new Error(String(url)) },
  }), { message: 'Open-Meteo 预报查询失败（连接或响应异常）' })
  await assert.rejects(openMeteo(input, {
    timeoutMs: 1,
    fetchImpl: async (_url, init) => {
      await new Promise(resolve => setTimeout(resolve, 15))
      init!.signal!.throwIfAborted()
      return Response.json({})
    },
  }), /天气查询超时/)
})

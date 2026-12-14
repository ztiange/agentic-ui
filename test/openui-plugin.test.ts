import test from 'node:test'
import assert from 'node:assert/strict'
import { createRuntime, defineApplication } from '../src/index.ts'
import { createTicketsCapability } from '../capabilities/tickets/capability.ts'
import createTicketQueryCapability, { ticketFilters } from '../capabilities/ticket-query/capability.ts'
import { QUERY_PROGRAM } from '../capabilities/ticket-query/prompt.ts'
import createWeatherCapability, { weatherFilters } from '../capabilities/weather/capability.ts'
import { fixtureForecast } from '../capabilities/weather/fixture.ts'
import { weatherOpenUIProgram } from '../capabilities/weather/openui.ts'
import { createQuotesCapability } from '../capabilities/quotes/capability.ts'
import { quotesOpenUIProgram } from '../capabilities/quotes/openui.ts'
import type { QuoteSnapshot } from '../capabilities/quotes/schema.ts'
import {
  parseOpenUIProgram, programFromArgs, queryArgsOfProgram,
} from '../src/openui/program.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { createMockTickets } from '../workspace/mock-tickets.ts'
import { app } from './support/runtime.ts'

function queryApplication(onPending: () => void = () => {}) {
  const now = Date.parse('2026-12-14T08:00:00.000Z')
  const base = createMockTickets('alice', () => now)
  const tickets = {
    ...base.tickets,
    pending(actorId: string) {
      onPending()
      return base.tickets.pending(actorId)
    },
  }
  return defineApplication({
    id: 'support-test',
    name: 'Support test',
    capabilities: [
      createTicketsCapability({ tickets }),
      createTicketQueryCapability({ tickets, now: () => now }),
    ],
  })
}

async function fixture(t: import('node:test').TestContext, policyFor?: (id: string) => any) {
  let pendingCalls = 0
  let time = Date.parse('2026-12-14T08:00:00.000Z')
  const host = createTestHostPort({ policyFor })
  const runtime = createRuntime({
    host, namespace: 'openui-test',
    applications: [queryApplication(() => { pendingCalls += 1 })],
    identity: async () => ({ accountId: 'alice' }),
    now: () => time,
  })
  const dispose = runtime.mount()
  t.after(dispose)
  const session = await host.session.create({ title: '测试', workspace: '' })
  return {
    host, runtime, session,
    ws: runtime.workspaceFor({ sessionId: session }),
    pendingCalls: () => pendingCalls,
    advance: (ms: number) => { time += ms },
  }
}

test('OpenUI 程序支持换布局和图，但只允许当前工具的一个只读 Query', () => {
  assert.ok(parseOpenUIProgram(QUERY_PROGRAM, 'tickets_query'))
  const reordered = QUERY_PROGRAM.replace('total, filters, body', 'body, filters, total')
  assert.ok(parseOpenUIProgram(reordered, 'tickets_query'))
  const metricOnly = `$day = "7"
data = Query("tickets_query", { days: $day, category: "全部" })
root = MetricIndicatorInline("" + data.totalCount, "张待处理工单")`
  assert.ok(parseOpenUIProgram(metricOnly, 'tickets_query'))
  for (const invalid of [
    QUERY_PROGRAM.replaceAll('tickets_query', 'ticket_open'),
    QUERY_PROGRAM + '\nwrite = Mutation("tickets_query", {})',
    QUERY_PROGRAM.replace('root = Stack([Card([', 'root = Form(['),
    QUERY_PROGRAM.replace('days: $days', 'days: $days }, {}, 1)'),
    QUERY_PROGRAM.replace('data.rows', '[]'),
  ]) assert.equal(parseOpenUIProgram(invalid, 'tickets_query'), null)
})

test('程序求值出开发宿主首查参数，工具入参和 Query 都可在服务端规范化后复核', () => {
  assert.deepEqual(queryArgsOfProgram(QUERY_PROGRAM, 'tickets_query', ticketFilters), { days: '30', category: '发票' })
  const renamed = QUERY_PROGRAM.replaceAll('$days', '$range').replaceAll('$category', '$kind')
  assert.deepEqual(queryArgsOfProgram(renamed, 'tickets_query', ticketFilters), { days: '30', category: '发票' })
  assert.equal(queryArgsOfProgram(QUERY_PROGRAM.replace('tickets_query', 'ticket_open'), 'tickets_query', ticketFilters), null)
  assert.equal(programFromArgs(JSON.stringify({ days: 30, category: '发票', card: QUERY_PROGRAM }), 'tickets_query', ticketFilters), QUERY_PROGRAM)
  assert.equal(programFromArgs(JSON.stringify({ card: QUERY_PROGRAM }), 'ticket_open', ticketFilters), null)
})

test('工单查询首屏复用同一次 Resolver 结果，筛选变更一次一查且不重复取首屏', async t => {
  const a = await fixture(t)
  const callId = 'query-30-invoice'
  const result = await a.host.callTool('tickets_query', {
    days: 30, category: '发票', card: QUERY_PROGRAM,
  }, a.session, callId)
  assert.equal(result.status, 'ok')
  assert.equal(result.callId, callId)
  assert.equal(result.data.totalCount, 3)
  assert.equal(a.pendingCalls(), 1)

  const opened = await a.ws.openUI(
    'tickets_query',
    { days: '30', category: '发票' },
    callId,
    { days: 30, category: '发票' },
  )
  assert.equal(opened.snapshotId, callId)
  assert.equal((opened.data as any).totalCount, 3)
  assert.equal(a.pendingCalls(), 1)

  await assert.rejects(
    a.ws.openUI('tickets_query', { days: '7', category: '发票' }, callId,
      { days: 30, category: '发票' }),
    { code: 'bad-material' },
  )
  await assert.rejects(
    a.ws.openUI('tickets_query', { days: '30', category: '发票' }, callId,
      { days: 7, category: '发票' }),
    { code: 'bad-material' },
  )
  assert.equal(a.pendingCalls(), 1)

  const filtered = await a.ws.queryUI(callId, { days: 7, category: '发票' })
  assert.equal((filtered.data as any).rows.length, 2)
  assert.equal(a.pendingCalls(), 2)
  await assert.rejects(a.ws.queryUI(callId, { category: '未知类型' }), { code: 'bad-material' })
  await assert.rejects(a.ws.queryUI(callId, { days: 365 }), { code: 'bad-material' })
  assert.equal(a.pendingCalls(), 2)
})

test('两个调用和两个会话按 callId 隔离，过期后不能读取旧数据', async t => {
  const a = await fixture(t)
  await a.host.callTool('tickets_query', { days: 30, category: '发票', card: QUERY_PROGRAM }, a.session, 'call-a')
  await a.host.callTool('tickets_query', {
    days: 7, category: '全部',
    card: QUERY_PROGRAM.replace('$days = "30"', '$days = "7"').replace('$category = "发票"', '$category = "全部"'),
  }, a.session, 'call-b')
  const first = await a.ws.openUI('tickets_query', { days: 30, category: '发票' }, 'call-a',
    { days: 30, category: '发票' })
  const second = await a.ws.openUI('tickets_query', { days: 7, category: '全部' }, 'call-b',
    { days: 7, category: '全部' })
  assert.equal((first.data as any).totalCount, 3)
  assert.equal((second.data as any).totalCount, 3)
  assert.deepEqual((second.data as any).rows.map((row: any) => row.id), ['T-1018', 'T-1002', 'T-1001'])

  const other = await a.host.session.create({ title: '另一个会话', workspace: '' })
  await assert.rejects(
    a.runtime.workspaceFor({ sessionId: other }).openUI(
      'tickets_query', { days: 30, category: '发票' }, 'call-a', { days: 30, category: '发票' },
    ),
    { code: 'stale-workspace' },
  )
  a.advance(30 * 60_000 + 1)
  await assert.rejects(
    a.ws.openUI('tickets_query', { days: 30, category: '发票' }, 'call-a',
      { days: 30, category: '发票' }),
    { code: 'stale-workspace' },
  )
})

test('行入口只按服务端真实主键定位，伪造标题或工单号都会拒绝', async t => {
  const a = await fixture(t)
  const callId = 'row-check'
  await a.host.callTool('tickets_query', { days: 30, category: '发票', card: QUERY_PROGRAM }, a.session, callId)
  const opened = await a.ws.openRow(callId, 'open-ticket', 'T-1001')
  assert.equal(opened.state, 'dispatched')
  assert.equal((await a.ws.current())?.surface, 'ticket.detail')
  for (const fake of ['发票抬头需要修改', 'T-9999', '', null]) {
    await assert.rejects(a.ws.openRow(callId, 'open-ticket', fake), { code: 'bad-material' })
  }
  await assert.rejects(a.ws.openRow(callId, 'forged-link', 'T-1001'), { code: 'bad-material' })
})

test('行入口 HTTP 回执使用宿主工具结果形状，浏览器可以直接判断成功', async t => {
  const a = await fixture(t)
  const callId = 'row-http'
  await a.host.callTool('tickets_query', {
    days: 30, category: '发票', card: QUERY_PROGRAM,
  }, a.session, callId)
  const { url, close } = await a.host.listen()
  t.after(close)
  const response = await fetch(url + '/agentic/openui/row', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agentic-protocol': '4' },
    body: JSON.stringify({ sessionId: a.session, callId, link: 'open-ticket', rowId: 'T-1001' }),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.result.status, 'ok')
  assert.equal(body.result.state, 'dispatched')
  assert.equal(body.result.data.id, 'T-1001')
})

test('权限独立：只有查询仍显示回答，办理入口由客户端隐藏且服务端拒绝越权', async t => {
  const a = app(t)
  const queryOnly = await a.runtime.openFree({ ...a.profile, tools: ['tickets_query'] })
  const result = await a.host.callTool('tickets_query', {
    days: 30, category: '发票', card: QUERY_PROGRAM,
  }, queryOnly.sessionId, 'query-only')
  assert.equal(result.status, 'ok')
  assert.equal(result.data.totalCount, 3)
  assert.deepEqual(a.runtime.toolSpecs(queryOnly.sessionId).map(tool => tool.name), ['tickets_query'])
  await assert.rejects(
    a.runtime.workspaceFor(queryOnly).openRow('query-only', 'open-ticket', 'T-1018'),
    { code: 'session-forbidden' },
  )

  const ticketOnly = await a.runtime.openFree({ ...a.profile, tools: ['ticket_open'] })
  const opened = await a.host.callTool('ticket_open', { ticketId: 'T-1001' }, ticketOnly.sessionId)
  assert.equal(opened.status, 'ok')
  assert.equal((await a.runtime.workspaceFor(ticketOnly).current())?.surface, 'ticket.detail')
})

test('只向有权调用查询的交互会话注入卡片提示词', async t => {
  const a = app(t, { policyFor: () => ({ tools: 'all', interactiveAnswers: true }) })
  const { sessionId } = await a.runtime.openFree({ ...a.profile, tools: ['tickets_query'] })
  const prompt = a.runtime.answerPrompt(sessionId, 'tickets_query', 'chat')
  assert.match(prompt, /只调用一次工具|只调用一次/)
  assert.match(prompt, /不要再用 Markdown 表格复述/)
  assert.ok(prompt.includes(QUERY_PROGRAM))
  assert.doesNotMatch(a.runtime.answerPrompt(sessionId, 'tickets_query', 'demo'), /不要用文字/)
  assert.equal(a.runtime.answerPrompt(null, 'tickets_query', 'chat'), '')
})

test('天气与行情只声明 OpenUI 能力即可共用 Renderer，首屏和筛选都复用同一 Resolver', async t => {
  let weatherReads = 0
  let quoteReads = 0
  const quotes: QuoteSnapshot = {
    source: '离线测试', asOf: '2026-12-14T08:00:00.000Z',
    requested: ['上证指数', '深证成指', '创业板指'], defaulted: false,
    quotes: [
      { symbol: 'sh000001', code: '000001', name: '上证指数', price: 3629.1, prevClose: 3652.71,
        open: 3616.7, high: 3634.02, low: 3604.43, change: -23.61, changePct: -0.65,
        volume: 558403534, amount: 851878480000, tradedAt: '2026-12-14 15:00:00' },
      { symbol: 'sz399001', code: '399001', name: '深证成指', price: 11240.2, prevClose: 11180.1,
        open: 11190, high: 11280, low: 11170, change: 60.1, changePct: 0.54,
        volume: 632000000, amount: 710000000000, tradedAt: '2026-12-14 15:00:00' },
      { symbol: 'sz399006', code: '399006', name: '创业板指', price: 2310.6, prevClose: 2300.2,
        open: 2302, high: 2320, low: 2298, change: 10.4, changePct: 0.45,
        volume: 180000000, amount: 220000000000, tradedAt: '2026-12-14 15:00:00' },
    ],
    unresolved: [], missing: [], skipped: [],
  }
  const host = createTestHostPort()
  const runtime = createRuntime({
    host, namespace: 'cross-business',
    applications: [
      defineApplication({
        id: 'weather-flow', name: 'Weather',
        capabilities: [createWeatherCapability({
          load: async input => { weatherReads += 1; return fixtureForecast(input) },
        })],
      }),
      defineApplication({
        id: 'quote-flow', name: 'Quotes',
        capabilities: [createQuotesCapability({
          loadQuotes: async () => { quoteReads += 1; return quotes },
        })],
      }),
    ],
    identity: async () => ({ accountId: 'alice' }),
  })
  const dispose = runtime.mount()
  t.after(dispose)
  const session = await host.session.create({ title: '跨业务', workspace: '' })
  const ws = runtime.workspaceFor({ sessionId: session })

  assert.ok(parseOpenUIProgram(weatherOpenUIProgram, 'weather_openui_query', weatherFilters))
  assert.equal(parseOpenUIProgram(
    weatherOpenUIProgram.replace('$days = "7"', '$days = "8"'),
    'weather_openui_query',
    weatherFilters,
  ), null)
  assert.ok(parseOpenUIProgram(quotesOpenUIProgram, 'quotes_openui_query'))

  const weatherArgs = { city: '上海', days: 7 }
  const weatherCall = await host.callTool('weather_openui_query', {
    ...weatherArgs, card: weatherOpenUIProgram,
  }, session, 'weather-7')
  assert.equal(weatherCall.status, 'ok')
  assert.equal(weatherReads, 1)
  const weatherOpened = await ws.openUI(
    'weather_openui_query', { city: '上海', days: '7' }, 'weather-7', weatherArgs,
  )
  assert.equal((weatherOpened.data as any).days.length, 7)
  assert.equal(weatherReads, 1)
  await ws.queryUI('weather-7', { days: 3 })
  assert.equal(weatherReads, 2)

  const symbols = ['上证指数', '深证成指', '创业板指']
  const quoteCall = await host.callTool('quotes_openui_query', {
    symbols, card: quotesOpenUIProgram,
  }, session, 'quotes-now')
  assert.equal(quoteCall.status, 'ok')
  assert.equal(quoteReads, 1)
  const quoteOpened = await ws.openUI(
    'quotes_openui_query', { symbols }, 'quotes-now', { symbols },
  )
  assert.equal((quoteOpened.data as any).quotes.length, 3)
  assert.equal(quoteReads, 1)
  assert.equal(runtime.toolSpecs(session).some(tool => tool.name === 'quotes_openui_query'), true)
})

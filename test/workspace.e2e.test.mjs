// @ts-check
/**
 * workspace 端到端：用户说「看下最新的上证指数」→ 模型调 `greet_ui_market_quotes`
 * → 界面被导航到行情面。hello-world、quotes 与 files 三个插件在这里组合，框架不认具体插件。
 *
 * 两层断言，各管各的：
 *
 * - **框架层**（真 http、真 SSE）：组合出的登记与工具形状、入参清洗、navigate 事件与回执、
 *   取不到行情时整次失败、只读面不收草稿；
 * - **领域层**（`quotes.mjs`，注入 `fetchImpl`）：标的解析、默认看板、GBK 解码、字段映射，
 *   以及「认不出 / 接口没给 / 网络失败」三条如实失败的路径。
 *
 * 全程不联网：行情一律由桩提供，测试不会因为行情接口抽风而变红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CODES, createAgenticHost } from '../src/index.mjs'
import { createTestHostPort } from '../src/testing/host.mjs'
import { createDemoDomain } from '../workspace/compose.mjs'
import {
  DEFAULT_BOARD,
  MAX_SYMBOLS,
  loadQuoteSnapshot,
  parseQuotes,
  resolveSymbol,
} from '../plugins/quotes/quotes.mjs'
import { WORKSPACE, callJson } from './support/hello.mjs'

/** @typedef {import('../workspace/compose.mjs').DemoDomainOptions} DemoDomainOptions */
/** @typedef {import('../plugins/quotes/quotes.mjs').QuoteSnapshot} QuoteSnapshot */
/** @typedef {import('../plugins/quotes/quotes.mjs').Quote} Quote */

// ───────────────────────── 脚手架 ─────────────────────────

/**
 * 把 demo 域（三个插件）、测试宿主与框架 host 装配起来，起一个真的 http 服务。
 * 行情读取一律由调用方注入 —— 测试不联网。
 *
 * @param {{ loadQuotes: DemoDomainOptions['loadQuotes'] }} options
 */
async function startWorld(options) {
  const domain = createDemoDomain({ loadQuotes: options.loadQuotes })
  const port = createTestHostPort()
  /** @type {any[]} */
  const events = []
  const host = createAgenticHost({
    // 组合根：宿主只声明用哪些插件，登记与适配器由组合器成对产生
    plugins: domain,
    host: port,
    workspace: WORKSPACE,
    onEvent: (event) => {
      events.push(event)
    },
  })
  await host.ready
  const dispose = host.mount()
  const { url, close } = await port.listen()
  const sessionId = await port.session.create({ title: '行情会话', workspace: WORKSPACE })

  return {
    domain,
    port,
    host,
    url,
    events,
    sessionId,
    stop: async () => {
      await dispose()
      await close()
    },
  }
}

/**
 * 行情读取桩：不联网，只记下模型点名的标的，回一份固定快照。
 * @returns {{ asked: string[][], load: (names: string[]) => Promise<QuoteSnapshot> }}
 */
function quoteStub() {
  /** @type {string[][]} */
  const asked = []
  return {
    asked,
    load: async (names) => {
      asked.push([...names])
      return {
        source: '测试桩（不联网）',
        asOf: '2026-12-12T01:00:00.000Z',
        requested: [...names],
        defaulted: names.length === 0,
        quotes: [
          {
            symbol: 'sh000001',
            code: '000001',
            name: '上证指数',
            price: 3629.1,
            prevClose: 3652.71,
            open: 3616.7,
            high: 3634.02,
            low: 3604.43,
            change: -23.61,
            changePct: -0.65,
            volume: 558403534,
            amount: 851878480000,
            tradedAt: '2026-12-11 16:14:27',
          },
        ],
        unresolved: [],
        missing: [],
        skipped: [],
      }
    },
  }
}

// ───────────────────────── 行情接口桩 ─────────────────────────

/** 名称的 GBK 字节（接口按 GBK 返回；用常量构造响应体，测试不联网）。 */
const GBK = {
  上证指数: 'c9cfd6a4d6b8cafd',
  深证成指: 'c9eed6a4b3c9d6b8',
  创业板指: 'b4b4d2b5b0e5d6b8',
  贵州茅台: 'b9f3d6ddc3a9cca8',
}

/**
 * 拼一行行情接口的返回：`v_<代码>="<~ 分隔的字段>";`。
 * 名称那一段要按 GBK 编码，所以先在字段数组里放占位符，再按字节拼回去。
 *
 * @param {string} symbol 行情代码，如 `sh000001`
 * @param {string} nameHex 名称的 GBK 字节（十六进制）
 * @param {Record<number, string>} [fields] 字段位置 → 值；缺的用 `0` 补齐
 * @returns {Buffer}
 */
function quoteLine(symbol, nameHex, fields = {}) {
  /** @type {string[]} */
  const parts = new Array(40).fill('0')
  parts[0] = '1'
  parts[1] = '\u0001'
  for (const [index, value] of Object.entries(fields)) parts[Number(index)] = value
  const [before, after] = `v_${symbol}="${parts.join('~')}";\n`.split('\u0001')
  return Buffer.concat([Buffer.from(before, 'ascii'), Buffer.from(nameHex, 'hex'), Buffer.from(after, 'ascii')])
}

/**
 * 给每个被请求的代码造一行最小行情（只关心「请求了谁、顺序如何」的测试用）。
 * @param {string[]} symbols
 * @returns {Buffer}
 */
function autoQuotes(symbols) {
  return Buffer.concat(symbols.map((symbol) => quoteLine(symbol, GBK.上证指数, { 2: symbol.slice(2), 3: '1.00' })))
}

/**
 * 行情接口的 fetch 桩：按 URL 分派到快照接口与检索接口，并记下每次请求。
 *
 * @param {{ quote?: (symbols: string[]) => Buffer, search?: (keyword: string) => string, fail?: boolean, status?: number }} [handlers]
 * @returns {{ urls: string[], fetchImpl: typeof fetch }}
 */
function fetchStub(handlers = {}) {
  /** @type {string[]} */
  const urls = []
  const impl = async (/** @type {string} */ url) => {
    urls.push(url)
    if (handlers.fail === true) throw new Error('网络不可达（测试注入）')
    if (handlers.status !== undefined) return { ok: false, status: handlers.status, arrayBuffer: async () => new ArrayBuffer(0) }
    if (url.startsWith('https://smartbox.gtimg.cn')) {
      const keyword = new URL(url).searchParams.get('q') ?? ''
      return body(Buffer.from(handlers.search?.(keyword) ?? 'v_hint="";', 'ascii'))
    }
    const symbols = url.slice('https://qt.gtimg.cn/q='.length).split(',')
    return body(handlers.quote?.(symbols) ?? Buffer.alloc(0))
  }
  return { urls, fetchImpl: /** @type {typeof fetch} */ (/** @type {unknown} */ (impl)) }
}

/**
 * @param {Buffer} buffer
 */
function body(buffer) {
  const copy = new Uint8Array(buffer).buffer
  return { ok: true, status: 200, arrayBuffer: async () => copy }
}

// ───────────────────────── 框架层：登记与打开 ─────────────────────────

test('登记派生：行情面是一个带数组参数的工具，形状与提示段都从登记来', async () => {
  // 1. 起服务（行情由桩给）
  const app = await startWorld({ loadQuotes: quoteStub().load })
  try {
    // 2. 读模型工具规格、登记清单与提示段
    const spec = app.host.toolSpecs().find((item) => item.name === 'greet_ui_market_quotes')
    const surfaces = await callJson(app.url, app.host.routes.surfaces)
    const prompt = app.port.renderPrompt(app.sessionId)
    // 3. 检查：工具名从登记派生；symbols 是字符串数组且不是必填；只读面没有 draft
    assert.ok(spec !== undefined, '登记里的 market.quotes 应派生出 greet_ui_market_quotes')
    assert.equal(spec.kind, 'surface')
    const parameters = /** @type {any} */ (spec.parameters)
    assert.equal(parameters.properties.symbols.type, 'array')
    assert.equal(parameters.properties.symbols.items.type, 'string')
    assert.equal(parameters.properties.symbols.items.maxLength, 24)
    assert.deepEqual(parameters.required, [], '没点名标的时整个省略 symbols，不能设成必填')
    assert.equal(parameters.properties.draft, undefined, '只读面不收草稿')
    // 4. 检查：UI 读到的登记就是这三个插件声明的四个面，提示段也带上了这个工具
    assert.deepEqual(
      /** @type {any[]} */ (surfaces.body.surfaces).map((surface) => surface.id),
      ['hello.world', 'hello.person', 'market.quotes', 'files.browse'],
    )
    assert.match(prompt, /greet_ui_market_quotes/)
  } finally {
    await app.stop()
  }
})

test('打开行情面：模型工具 → navigate 事件指向 quotes 视图，零业务写', async () => {
  // 1. 起服务并记下行情桩
  const stub = quoteStub()
  const app = await startWorld({ loadQuotes: stub.load })
  try {
    // 2. 像模型那样调一次行情工具（用户说「看下最新的上证指数」）
    const result = await app.port.callTool('greet_ui_market_quotes', { symbols: ['上证指数'] }, app.sessionId)
    // 3. 检查：只推一条 navigate，目标带着快照一起到界面
    assert.equal(result.status, 'ok')
    assert.equal(result.data.surface, 'market.quotes')
    assert.equal(typeof result.data.commandId, 'string')
    const navigate = app.events.at(-1)
    assert.equal(navigate?.kind, 'navigate')
    assert.equal(navigate?.surface, 'market.quotes')
    assert.equal(navigate?.target.kind, 'page')
    assert.equal(navigate?.target.view, 'quotes')
    assert.equal(navigate?.target.params.quotes[0].name, '上证指数')
    assert.deepEqual(stub.asked, [['上证指数']], '点名的标的原样交给领域')
    // 4. 界面回报已应用
    const ack = await callJson(app.url, app.host.routes.navigateAck, {
      method: 'POST',
      body: { commandId: result.data.commandId, status: 'applied' },
    })
    assert.equal(ack.body.ok, true)
    assert.equal(ack.body.status, 'applied')
    assert.equal(ack.body.target.view, 'quotes')
  } finally {
    await app.stop()
  }
})

test('入参按登记清洗：非字符串、空串、声明外的键都进不了领域，超长截断', async () => {
  // 1. 起服务
  const stub = quoteStub()
  const app = await startWorld({ loadQuotes: stub.load })
  try {
    // 2. 故意夹带一个数字、一个空串、一个超长标的与一个声明外的字段
    const result = await app.port.callTool(
      'greet_ui_market_quotes',
      { symbols: ['上证指数', 600519, '   ', 'x'.repeat(40)], 发明字段: 'x' },
      app.sessionId,
    )
    // 3. 检查：领域只拿到白名单里的字符串，超长的按 maxLength 截断
    assert.equal(result.status, 'ok')
    assert.deepEqual(stub.asked, [['上证指数', 'x'.repeat(24)]])
  } finally {
    await app.stop()
  }
})

test('没点名标的：整个省略 symbols，领域收到空数组', async () => {
  // 1. 起服务
  const stub = quoteStub()
  const app = await startWorld({ loadQuotes: stub.load })
  try {
    // 2. 用户只说「看看股市行情」，模型不带 symbols
    const result = await app.port.callTool('greet_ui_market_quotes', {}, app.sessionId)
    // 3. 检查：照样打开，领域收到的是空数组（默认看板由领域侧决定）
    assert.equal(result.status, 'ok')
    assert.deepEqual(stub.asked, [[]])
    assert.equal(app.events.at(-1)?.target.view, 'quotes')
  } finally {
    await app.stop()
  }
})

test('取不到行情：整次失败，不打开装着假数字的页面', async () => {
  // 1. 起一个行情读取会失败的服务
  const app = await startWorld({
    loadQuotes: async () => {
      throw new Error('行情接口返回 503')
    },
  })
  try {
    // 2. 尝试打开行情面
    const result = await app.port.callTool('greet_ui_market_quotes', { symbols: ['上证指数'] }, app.sessionId)
    // 3. 检查：如实报错并带上原因；一条事件都没推
    assert.equal(result.status, 'error')
    assert.equal(result.code, CODES.domainError)
    assert.match(result.message, /取行情失败/)
    assert.match(result.message, /503/)
    assert.equal(app.events.length, 0)
  } finally {
    await app.stop()
  }
})

test('只读面不收草稿：带 draft 调用被拒，零事件', async () => {
  // 1. 起服务
  const app = await startWorld({ loadQuotes: quoteStub().load })
  try {
    // 2. 尝试给行情面推草稿
    const result = await app.port.callTool(
      'greet_ui_market_quotes',
      { draft: { symbols: ['上证指数'] } },
      app.sessionId,
    )
    // 3. 检查：按登记拒绝，理由是「不收草稿」
    assert.equal(result.status, 'error')
    assert.equal(result.code, CODES.noDraft)
    assert.equal(app.events.length, 0)
  } finally {
    await app.stop()
  }
})

test('回归：另外两个面照旧工作，未登记的行情工具被拒', async () => {
  // 1. 起服务
  const app = await startWorld({ loadQuotes: quoteStub().load })
  try {
    // 2. 打开 Hello World、跟某人打招呼、缺姓名各一次（每次都当场看推出来的那条事件）
    const world = await app.port.callTool('greet_ui_hello_world', {}, app.sessionId)
    const worldEvent = app.events.at(-1)
    const person = await app.port.callTool('greet_ui_hello_person', { name: '张三' }, app.sessionId)
    const personEvent = app.events.at(-1)
    const missing = await app.port.callTool('greet_ui_hello_person', {}, app.sessionId)
    // 3. 检查：前两个面照旧；缺必填按登记拒绝
    assert.equal(world.status, 'ok')
    assert.equal(worldEvent?.target.params.message, 'Hello, world')
    assert.equal(person.status, 'ok')
    assert.equal(personEvent?.target.params.message, 'Hello，张三')
    assert.equal(missing.status, 'error')
    assert.equal(missing.code, CODES.badDraft)
    // 4. 尝试一个名字相近但没登记的工具 → 应被拒绝：助手不能凭空发明界面
    const unknown = await app.host.executeTool('greet_ui_market_quote', {}, { sessionId: app.sessionId })
    assert.equal(unknown.status, 'error')
    assert.equal(unknown.code, CODES.unknownSurface)
  } finally {
    await app.stop()
  }
})

// ───────────────────────── 领域层：quotes.mjs ─────────────────────────

test('默认看板：没点名标的时只请求三大指数，并如实标出 defaulted', async () => {
  // 1. 准备一个只按请求造数据的桩
  const stub = fetchStub({ quote: autoQuotes })
  // 2. 不给任何标的读一次
  const snapshot = await loadQuoteSnapshot([], {
    fetchImpl: stub.fetchImpl,
    now: () => Date.parse('2026-12-12T01:00:00.000Z'),
  })
  // 3. 检查：只请求了默认看板那三个代码；requested 为空、defaulted 为真
  assert.deepEqual(DEFAULT_BOARD, ['上证指数', '深证成指', '创业板指'])
  assert.deepEqual(stub.urls, ['https://qt.gtimg.cn/q=sh000001,sz399001,sz399006'])
  assert.equal(snapshot.defaulted, true)
  assert.deepEqual(snapshot.requested, [])
  assert.deepEqual(
    snapshot.quotes.map((quote) => quote.symbol),
    ['sh000001', 'sz399001', 'sz399006'],
  )
  assert.equal(snapshot.asOf, '2026-12-12T01:00:00.000Z')
})

test('行情词展开：只说「股市行情」时按默认看板取数，但不谎称用户点过名', async () => {
  // 1. 准备桩
  const stub = fetchStub({ quote: autoQuotes })
  // 2. 只给一个行情词
  const snapshot = await loadQuoteSnapshot(['股市行情'], { fetchImpl: stub.fetchImpl })
  // 3. 检查：取的是三大指数；requested 原样记下用户说的话
  assert.deepEqual(stub.urls, ['https://qt.gtimg.cn/q=sh000001,sz399001,sz399006'])
  assert.equal(snapshot.defaulted, false)
  assert.deepEqual(snapshot.requested, ['股市行情'])
})

test('字段映射与 GBK 解码：名称、时点与成交额单位都按接口原样落位', async () => {
  // 1. 准备一条字段齐全的行情返回
  const stub = fetchStub({
    quote: () =>
      quoteLine('sh000001', GBK.上证指数, {
        2: '000001',
        3: '3629.10',
        4: '3652.71',
        5: '3616.70',
        6: '558403534',
        30: '20261211161427',
        31: '-23.61',
        32: '-0.65',
        33: '3634.02',
        34: '3604.43',
        37: '85187848.00',
      }),
  })
  // 2. 读一次
  const snapshot = await loadQuoteSnapshot(['上证指数'], { fetchImpl: stub.fetchImpl })
  // 3. 检查：名称按 GBK 解码；数值与时点按接口位置落位；成交额由「万」换算成元
  const quote = snapshot.quotes[0]
  assert.equal(quote.symbol, 'sh000001')
  assert.equal(quote.code, '000001')
  assert.equal(quote.name, '上证指数')
  assert.equal(quote.price, 3629.1)
  assert.equal(quote.prevClose, 3652.71)
  assert.equal(quote.open, 3616.7)
  assert.equal(quote.high, 3634.02)
  assert.equal(quote.low, 3604.43)
  assert.equal(quote.change, -23.61)
  assert.equal(quote.changePct, -0.65)
  assert.equal(quote.volume, 558403534)
  assert.equal(quote.amount, 851878480000)
  assert.equal(quote.tradedAt, '2026-12-11 16:14:27')
})

test('混合点名：按用户说的顺序出结果，认不出的如实列进 unresolved', async () => {
  // 1. 准备桩：检索接口只认「贵州茅台」
  const stub = fetchStub({
    quote: (symbols) =>
      Buffer.concat([
        quoteLine('sh000001', GBK.上证指数, { 2: '000001', 3: '3629.10' }),
        ...symbols.filter((symbol) => symbol === 'sh600519').map((symbol) => quoteLine(symbol, GBK.贵州茅台, { 2: '600519', 3: '1500.00' })),
      ]),
    search: (keyword) =>
      keyword === '贵州茅台' ? String.raw`v_hint="sh~600519~\u8d35\u5dde\u8305\u53f0~gzmt~GP-A";` : 'v_hint="";',
  })
  // 2. 点名里混着别名、带前缀代码、裸代码、要检索的名称与一个认不出的词
  const snapshot = await loadQuoteSnapshot(['上证指数', 'sh600519', '000001', '贵州茅台', '比特币'], {
    fetchImpl: stub.fetchImpl,
  })
  // 3. 检查：结果按点名顺序去重；裸代码与检索都收敛到同一个代码；认不出的单列
  assert.deepEqual(
    snapshot.quotes.map((quote) => quote.symbol),
    ['sh000001', 'sh600519'],
  )
  assert.deepEqual(snapshot.unresolved, ['比特币'])
  assert.equal(snapshot.quotes[1].name, '贵州茅台')
  assert.ok(
    stub.urls.includes('https://qt.gtimg.cn/q=sh000001,sh600519'),
    `快照请求应按去重后的代码：${stub.urls.join(' | ')}`,
  )
  assert.equal(
    stub.urls.filter((url) => url.startsWith('https://smartbox.gtimg.cn')).length,
    2,
    '两个本地认不出的说法都要去检索',
  )
})

test('认出来了但接口没给数据：如实列进 missing，其余照常显示', async () => {
  // 1. 准备桩：快照接口只回一个代码
  const stub = fetchStub({
    quote: () => quoteLine('sh000001', GBK.上证指数, { 2: '000001', 3: '3629.10' }),
  })
  // 2. 点名一个真实代码与一个接口不会给数据的代码
  const snapshot = await loadQuoteSnapshot(['上证指数', 'sh999999'], { fetchImpl: stub.fetchImpl })
  // 3. 检查：查到的照常显示，没给数据的单列，不编数字
  assert.deepEqual(
    snapshot.quotes.map((quote) => quote.symbol),
    ['sh000001'],
  )
  assert.deepEqual(snapshot.missing, ['sh999999'])
})

test('一个都没认出来：整次失败，不打开空页面', async () => {
  // 1. 准备一个检索不到任何东西的桩
  const stub = fetchStub({ search: () => 'v_hint="";' })
  // 2. 尝试读一个不支持的标的 → 应被拒绝
  await assert.rejects(
    () => loadQuoteSnapshot(['比特币'], { fetchImpl: stub.fetchImpl }),
    /没有认出任何标的（比特币）/,
  )
})

test('网络失败与接口报错：如实抛出，不退化成假数据', async () => {
  // 1. 网络不可达
  const offline = fetchStub({ fail: true })
  // 2. 接口返回 503
  const broken = fetchStub({ status: 503 })
  // 3. 检查：两种都抛错，理由分别是网络与状态码
  await assert.rejects(() => loadQuoteSnapshot(['上证指数'], { fetchImpl: offline.fetchImpl }), /网络不可达/)
  await assert.rejects(() => loadQuoteSnapshot(['上证指数'], { fetchImpl: broken.fetchImpl }), /行情接口返回 503/)
})

test('超过上限：只查前几个，多出来的如实列进 skipped', async () => {
  // 1. 准备桩
  const stub = fetchStub({ quote: autoQuotes })
  // 2. 点名九个本地就能认出的指数
  const names = ['上证指数', '深证成指', '创业板指', '沪深300', '上证50', '科创50', '中证500', '中证1000', '中小板指']
  const snapshot = await loadQuoteSnapshot(names, { fetchImpl: stub.fetchImpl })
  // 3. 检查：只请求前 MAX_SYMBOLS 个，多出来的那一个单列
  assert.equal(snapshot.quotes.length, MAX_SYMBOLS)
  assert.deepEqual(snapshot.skipped, ['中小板指'])
  assert.equal(stub.urls.length, 1)
})

test('标的解析规则：别名、带前缀代码与裸六位代码', () => {
  // 1. 别名与带前缀代码
  assert.equal(resolveSymbol('上证指数'), 'sh000001')
  assert.equal(resolveSymbol(' 沪指 '), 'sh000001')
  assert.equal(resolveSymbol('创业板'), 'sz399006')
  assert.equal(resolveSymbol('SH600519'), 'sh600519')
  // 2. 裸六位代码：指数段按对应市场，其余按首位推市场
  assert.equal(resolveSymbol('000001'), 'sh000001')
  assert.equal(resolveSymbol('399006'), 'sz399006')
  assert.equal(resolveSymbol('899050'), 'bj899050')
  assert.equal(resolveSymbol('600519'), 'sh600519')
  assert.equal(resolveSymbol('300750'), 'sz300750')
  // 3. 认不出的交给检索，不在这里猜
  assert.equal(resolveSymbol('贵州茅台'), null)
  assert.equal(resolveSymbol(''), null)
  assert.equal(resolveSymbol('12345'), null)
})

test('空壳返回：没有名称的条目不算数据', () => {
  // 1. 接口对认不出的代码会回一个空壳
  const parsed = parseQuotes('v_pv_none_match="1";')
  // 2. 检查：映射为空，调用方据此记 missing 或整次失败
  assert.equal(parsed.size, 0)
})

/** 断言用：行情快照里的每条行情都必须带齐界面要显示的字段。 */
const QUOTE_KEYS = [
  'symbol',
  'code',
  'name',
  'price',
  'prevClose',
  'open',
  'high',
  'low',
  'change',
  'changePct',
  'volume',
  'amount',
  'tradedAt',
]

test('行情形状：界面拿到的每条行情字段齐全', async () => {
  // 1. 准备桩并读一次
  const stub = fetchStub({ quote: autoQuotes })
  const snapshot = await loadQuoteSnapshot(['上证指数'], { fetchImpl: stub.fetchImpl })
  // 2. 检查：字段名与登记给界面的形状一致，缺一个界面就会显示成空白
  const quote = /** @type {Quote} */ (snapshot.quotes[0])
  assert.deepEqual(Object.keys(quote).sort(), [...QUOTE_KEYS].sort())
})

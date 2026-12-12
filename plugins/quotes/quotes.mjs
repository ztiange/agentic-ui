// @ts-check
/**
 * 行情数据源：把「用户说的标的」变成「一页行情快照」。
 *
 * 这个文件是**领域侧**的，框架不认识它：适配器只管把 `market.quotes` 的参数交给这里，
 * 拿回一个可以直接塞进 `navigate` 目标 params 的快照。
 *
 * 两条规矩：
 *
 * 1. **拿不到就报错，绝不编数字。** 网络失败、接口没给数据、标的认不出来 —— 都要么整次失败，
 *    要么在快照里如实列进 `unresolved` / `missing`，页面上看得见。演示数据冒充「最新价」是最不能做的事。
 * 2. **解析结果必须可见。** 裸代码有歧义（`000001` 可以是上证指数也可以是平安银行），
 *    这里按固定规则解析，页面把解析出的名称与代码一起显示，猜错了人一眼能看出来。
 *
 * 数据来自腾讯财经的公开行情接口（`qt.gtimg.cn` 批量快照、`smartbox.gtimg.cn` 名称检索），
 * 零依赖：只用 node 内置的 `fetch` 与 `TextDecoder('gbk')`。测试用 `fetchImpl` 注入桩，不联网。
 */

/** 默认看板：用户只说「看看行情」而没点名任何标的时显示这三条。 */
export const DEFAULT_BOARD = ['上证指数', '深证成指', '创业板指']

/** 一次最多查几个标的：行情接口按代码批量取，太多会把一次打开拖成好几秒。 */
export const MAX_SYMBOLS = 8

/** 行情快照接口：一次请求取一批代码。 */
const QUOTE_ENDPOINT = 'https://qt.gtimg.cn/q='
/** 名称/代码检索接口：返回 `市场~代码~名称~拼音~类型`，名称里的汉字是 \uXXXX 转义。 */
const SEARCH_ENDPOINT = 'https://smartbox.gtimg.cn/s3/'
const DEFAULT_TIMEOUT_MS = 8000
/** 只认 A 股与境内指数：港股、美股、场外基金不在这个 demo 的范围里，认不出来就如实说。 */
const MARKETS = new Set(['sh', 'sz', 'bj'])

/** 常见指数的口语说法 → 行情代码。键在 {@link normalizeName} 之后比对。 */
const ALIASES = new Map([
  ['上证指数', 'sh000001'],
  ['上证综指', 'sh000001'],
  ['上证', 'sh000001'],
  ['沪指', 'sh000001'],
  ['大盘', 'sh000001'],
  ['深证成指', 'sz399001'],
  ['深成指', 'sz399001'],
  ['深指', 'sz399001'],
  ['创业板指', 'sz399006'],
  ['创业板', 'sz399006'],
  ['沪深300', 'sh000300'],
  ['上证50', 'sh000016'],
  ['科创50', 'sh000688'],
  ['中证500', 'sh000905'],
  ['中证1000', 'sh000852'],
  ['中小板指', 'sz399005'],
  ['北证50', 'bj899050'],
])

/** 只说「行情」而没点名标的的说法：按默认看板展开。 */
const BOARD_WORDS = new Set(['行情', '股市', '股市行情', '股票行情', 'a股', 'a股行情', '大盘行情', '市场行情', '最新行情'])

/**
 * 行情接口返回的字段位置（`~` 分隔）。位置是接口约定，改接口就得改这里。
 * 核对依据：`sh600519` 的 [3]=现价 [4]=昨收 [5]=今开 [6]=成交量(手) [30]=时点 [31]=涨跌 [32]=涨跌幅 [33]=最高 [34]=最低 [37]=成交额(万)。
 */
const FIELD = {
  name: 1,
  code: 2,
  price: 3,
  prevClose: 4,
  open: 5,
  volume: 6,
  tradedAt: 30,
  change: 31,
  changePct: 32,
  high: 33,
  low: 34,
  /** 成交额，单位「万」；这里换算成元，界面不用再记第二种单位。 */
  amount: 37,
}

/**
 * @typedef {object} Quote
 * @property {string} symbol 行情代码，如 `sh000001`
 * @property {string} code 去掉市场前缀的代码
 * @property {string} name 标的名称（接口给的，不是我们猜的）
 * @property {number|null} price 最新价
 * @property {number|null} prevClose 昨收
 * @property {number|null} open 今开
 * @property {number|null} high 最高
 * @property {number|null} low 最低
 * @property {number|null} change 涨跌额
 * @property {number|null} changePct 涨跌幅（百分数，1.08 表示 1.08%）
 * @property {number|null} volume 成交量（手）
 * @property {number|null} amount 成交额（元）
 * @property {string|null} tradedAt 行情时点，`YYYY-MM-DD HH:mm:ss`（北京时间，接口原样）
 */

/**
 * @typedef {object} QuoteSnapshot
 * @property {string} source 数据来源说明，界面照抄给人看
 * @property {string} asOf 本次读取时点（ISO）
 * @property {string[]} requested 用户/模型点名的标的（原样，去重去空）
 * @property {boolean} defaulted 没点名任何标的，用的是默认看板
 * @property {Quote[]} quotes 查到的行情
 * @property {string[]} unresolved 认不出来的标的（不支持的市场或查不到）
 * @property {string[]} missing 认出来了但接口没给数据的代码
 * @property {string[]} skipped 超过 {@link MAX_SYMBOLS} 没查的标的
 */

/**
 * @typedef {object} QuoteOptions
 * @property {typeof fetch} [fetchImpl] 注入的 fetch（测试用）；缺省用全局 fetch
 * @property {number} [timeoutMs] 单次请求超时
 * @property {() => number} [now]
 */

/**
 * 读一批标的的行情快照。
 *
 * @param {string[]} names 用户/模型点名的标的；空数组表示没点名，按默认看板处理
 * @param {QuoteOptions} [options]
 * @returns {Promise<QuoteSnapshot>}
 */
export async function loadQuoteSnapshot(names, options = {}) {
  const now = options.now ?? (() => Date.now())
  const requested = uniqueText(names)
  // 没点名就是默认看板：默认看板本身已经是指数名，不需要再过一遍「行情词」展开
  const defaulted = requested.length === 0
  const expanded = defaulted ? [...DEFAULT_BOARD] : expandBoardWords(requested)
  const wanted = expanded.slice(0, MAX_SYMBOLS)
  const skipped = expanded.slice(MAX_SYMBOLS)

  /** @type {Map<string, string|null>} 原始说法 → 行情代码；null 表示没认出来 */
  const resolved = new Map()
  /** @type {string[]} */
  const toSearch = []
  for (const raw of wanted) {
    const known = resolveSymbol(raw)
    resolved.set(raw, known)
    if (known === null) toSearch.push(raw)
  }
  // 名称检索要联网：一次失败整次失败，不猜「大概是这个」
  const searched = await Promise.all(toSearch.map((raw) => searchSymbol(raw, options)))
  for (const [index, raw] of toSearch.entries()) resolved.set(raw, searched[index] ?? null)

  // 按用户点名的顺序出结果：先说的排前面，认不出的按原顺序列在后面
  /** @type {string[]} */
  const symbols = []
  /** @type {string[]} */
  const unresolved = []
  for (const raw of wanted) {
    const symbol = resolved.get(raw) ?? null
    if (symbol === null) {
      unresolved.push(raw)
      continue
    }
    if (!symbols.includes(symbol)) symbols.push(symbol)
  }

  if (symbols.length === 0) {
    const detail = defaulted ? '默认看板' : requested.join('、')
    throw new Error(`没有认出任何标的（${detail}）：这个 demo 只认沪深北的指数与个股`)
  }

  const text = await fetchText(`${QUOTE_ENDPOINT}${symbols.join(',')}`, options)
  const parsed = parseQuotes(text)
  /** @type {Quote[]} */
  const quotes = []
  /** @type {string[]} */
  const missing = []
  for (const symbol of symbols) {
    const quote = parsed.get(symbol)
    if (quote === undefined) {
      missing.push(symbol)
      continue
    }
    quotes.push(quote)
  }
  if (quotes.length === 0) {
    throw new Error(`行情接口没有返回数据（${symbols.join('、')}）`)
  }

  return {
    source: '腾讯财经行情接口（qt.gtimg.cn）',
    asOf: new Date(now()).toISOString(),
    requested,
    defaulted,
    quotes,
    unresolved,
    missing,
    skipped,
  }
}

/**
 * 不联网的解析：别名表、带市场前缀的代码、裸六位代码。
 * 认不出来返回 null，交给 {@link searchSymbol}。
 *
 * 裸代码的规则是固定的，且偏指数：`000xxx` 按上证系列、`399xxx` 按深证系列、`899xxx` 按北证系列
 * 解释（这三个段在对应市场就是指数），其余按首位推市场。歧义靠页面显示的名称与代码兜住。
 *
 * @param {string} raw
 * @returns {string|null}
 */
export function resolveSymbol(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return null

  const alias = ALIASES.get(normalizeName(text))
  if (alias !== undefined) return alias

  const prefixed = /^(sh|sz|bj)(\d{6})$/i.exec(text)
  if (prefixed !== null) return `${prefixed[1].toLowerCase()}${prefixed[2]}`

  const bare = /^(\d{6})$/.exec(text)
  if (bare === null) return null
  const code = bare[1]
  if (/^000\d{3}$/.test(code)) return `sh${code}`
  if (/^399\d{3}$/.test(code)) return `sz${code}`
  if (/^899\d{3}$/.test(code)) return `bj${code}`
  const head = code[0]
  if (head === '6' || head === '5' || head === '9') return `sh${code}`
  if (head === '0' || head === '3' || head === '1' || head === '2') return `sz${code}`
  if (head === '4' || head === '8') return `bj${code}`
  return null
}

/**
 * 名称检索：只在沪深北里挑，优先名称完全相等，否则取第一个候选。
 * 接口失败会抛错（由 {@link fetchText} 抛出），不静默当成「没找到」。
 *
 * @param {string} raw
 * @param {QuoteOptions} options
 * @returns {Promise<string|null>}
 */
async function searchSymbol(raw, options) {
  const text = await fetchText(`${SEARCH_ENDPOINT}?v=2&q=${encodeURIComponent(raw)}&t=all`, options)
  const matched = /v_hint="([^"]*)"/.exec(text)
  if (matched === null) return null
  const wanted = normalizeName(raw)
  /** @type {string|null} */
  let first = null
  for (const entry of matched[1].split('^')) {
    if (entry === '') continue
    const fields = entry.split('~')
    const market = String(fields[0] ?? '').toLowerCase()
    const code = String(fields[1] ?? '')
    const name = unescapeUnicode(String(fields[2] ?? ''))
    if (!MARKETS.has(market) || !/^\d{6}$/.test(code)) continue
    const symbol = `${market}${code}`
    if (normalizeName(name) === wanted) return symbol
    if (first === null) first = symbol
  }
  return first
}

/**
 * 行情接口返回 → 代码到行情的映射。接口没给的代码不会出现在映射里（调用方据此记 missing）。
 *
 * @param {string} text
 * @returns {Map<string, Quote>}
 */
export function parseQuotes(text) {
  /** @type {Map<string, Quote>} */
  const quotes = new Map()
  const pattern = /v_([a-z]{2}\d{6})="([^"]*)"/g
  for (const matched of text.matchAll(pattern)) {
    const symbol = matched[1]
    const fields = matched[2].split('~')
    const name = String(fields[FIELD.name] ?? '').trim()
    // 认不出的代码接口会回一个空壳：没有名称就当没给数据
    if (name === '') continue
    quotes.set(symbol, {
      symbol,
      code: String(fields[FIELD.code] ?? '').trim() || symbol.slice(2),
      name,
      price: toNumber(fields[FIELD.price]),
      prevClose: toNumber(fields[FIELD.prevClose]),
      open: toNumber(fields[FIELD.open]),
      high: toNumber(fields[FIELD.high]),
      low: toNumber(fields[FIELD.low]),
      change: toNumber(fields[FIELD.change]),
      changePct: toNumber(fields[FIELD.changePct]),
      volume: toNumber(fields[FIELD.volume]),
      amount: toWan(toNumber(fields[FIELD.amount])),
      tradedAt: toTradedAt(fields[FIELD.tradedAt]),
    })
  }
  return quotes
}

/**
 * @param {string} url
 * @param {QuoteOptions} options
 * @returns {Promise<string>}
 */
async function fetchText(url, options) {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`行情接口返回 ${response.status}`)
  return decodeGbk(await response.arrayBuffer())
}

/**
 * 行情接口按 GBK 返回；node 自带完整 ICU 时 `TextDecoder('gbk')` 可用。
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
function decodeGbk(buffer) {
  try {
    return new TextDecoder('gbk').decode(buffer)
  } catch {
    throw new Error('当前 node 没有 GBK 解码器（需要完整 ICU），读不了行情接口的返回')
  }
}

/**
 * 去空、去重、保序。
 * @param {unknown[]} values
 * @returns {string[]}
 */
function uniqueText(values) {
  /** @type {string[]} */
  const out = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text === '' || out.includes(text)) continue
    out.push(text)
  }
  return out
}

/**
 * 「行情」「A股」这类没有点名标的的说法 → 展开成默认看板。
 * @param {string[]} names
 * @returns {string[]}
 */
function expandBoardWords(names) {
  /** @type {string[]} */
  const out = []
  for (const name of names) {
    if (BOARD_WORDS.has(normalizeName(name))) {
      for (const board of DEFAULT_BOARD) if (!out.includes(board)) out.push(board)
      continue
    }
    if (!out.includes(name)) out.push(name)
  }
  return out
}

/**
 * @param {string} raw
 * @returns {string}
 */
function normalizeName(raw) {
  return String(raw ?? '')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

/**
 * @param {string} raw
 * @returns {string}
 */
function unescapeUnicode(raw) {
  return raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/**
 * @param {string|undefined} raw
 * @returns {number|null}
 */
function toNumber(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/**
 * 万 → 元。
 * @param {number|null} value
 * @returns {number|null}
 */
function toWan(value) {
  return value === null ? null : Math.round(value * 10_000)
}

/**
 * `20261211161427` → `2026-12-11 16:14:27`；不是这个形状就原样给出来，不编时点。
 * @param {string|undefined} raw
 * @returns {string|null}
 */
function toTradedAt(raw) {
  const text = String(raw ?? '').trim()
  const matched = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(text)
  if (matched === null) return text === '' ? null : text
  const [, year, month, day, hour, minute, second] = matched
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`
}

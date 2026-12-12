// @ts-check
/**
 * 行情插件：一个面（`market.quotes`），把用户点名的标的换成一页真实行情快照。
 *
 * 它是「一个页面 = 一个插件」的第二个样例，与 `hello-world` 平级：
 *
 * - 面、参数声明、工具意图都在这一个文件里，不再往宿主的登记数组里塞；
 * - `resolveTarget` 只回答自己这一面，宿主不再需要 `if (surface.id === 'market.quotes')`；
 * - 页面怎么画在 `view.mjs`，数据从哪来在 `quotes.mjs`，两者都不进框架。
 *
 * 拿不到就整次失败，绝不编数字：网络失败、接口没给数据、一个标的都认不出来 —— 都要么整次失败，
 * 要么如实列进快照的 `unresolved` / `missing`，页面上看得见。
 */
import { AgenticError, CODES } from '../../src/index.mjs'
import { loadQuoteSnapshot } from './quotes.mjs'

/** 面 id：工具名 `greet_ui_market_quotes` 与 navigate 事件里的 `surface` 都从它派生。 */
export const QUOTES_SURFACE_ID = 'market.quotes'

/**
 * @typedef {object} QuotesOptions
 * @property {(names: string[]) => Promise<import('./quotes.mjs').QuoteSnapshot>} [loadQuotes] 行情读取；缺省走真实接口，测试注入桩
 * @property {() => number} [now]
 */

/**
 * 面声明：带数组参数、零草稿、零落锤。
 * @type {import('../../src/registry.mjs').Surface}
 */
export const QUOTES_SURFACE = {
  id: QUOTES_SURFACE_ID,
  title: '股市行情',
  intent:
    '把用户想看的行情转给 UI：用户说「看下最新的上证指数」「茅台现在多少」这类话时，把点名的标的放进 symbols，界面显示行情快照。' +
    '用户只说「看看股市行情」而没点名任何标的时，整个省略 symbols，界面显示默认的三大指数。只看行情，不下单、不交易。',
  kind: 'view',
  scope: 'page',
  params: [
    {
      name: 'symbols',
      type: 'array',
      description:
        '用户点名的标的，原样取他说的话（例如 ["上证指数"]、["贵州茅台", "300750"]）。最多 8 个；' +
        '他没点名就整个省略，不要替他猜，也不要把「行情」这种词当成标的。',
      items: {
        name: 'symbol',
        type: 'string',
        description: '一个标的的名称或代码，例如「上证指数」「创业板指」「贵州茅台」「600519」「sh000001」。',
        maxLength: 24,
      },
    },
  ],
  draft: null,
  lands: '只读一面：没有任何落锤动作，行情不会触发任何交易或写入',
}

/**
 * 建行情插件。
 * @param {QuotesOptions} [options]
 * @returns {import('../../src/plugin.mjs').SurfacePlugin}
 */
export function createQuotesPlugin(options = {}) {
  const now = options.now ?? (() => Date.now())
  const loadQuotes = options.loadQuotes ?? ((names) => loadQuoteSnapshot(names, { now }))
  /** 这个面被打开过几次：证明「同一面可以反复打开」，每次带自己的序号。 */
  let opens = 0

  return {
    id: 'quotes',
    surfaces: [QUOTES_SURFACE],
    /** 面 → 页面目标；行情随目标一起交给壳。参数已由 host 按登记清洗过。 */
    resolveTarget: async ({ params }) => {
      opens += 1
      // host 已按登记清洗：symbols 是字符串数组（可能为空数组，也可能整个没给）
      const names = Array.isArray(params?.symbols) ? params.symbols.filter((item) => typeof item === 'string') : []
      try {
        const snapshot = await loadQuotes(names)
        return { kind: 'page', view: 'quotes', params: { ...snapshot, opens } }
      } catch (error) {
        // 拿不到行情就整次失败：让模型如实说「没取到」，也不打开一个装着假数字的页面
        throw new AgenticError(
          502,
          CODES.domainError,
          `取行情失败，界面没有打开：${String(/** @type {any} */ (error)?.message ?? error)}`,
        )
      }
    },
  }
}

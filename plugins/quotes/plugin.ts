import { AgenticError, CODES, definePlugin, defineView, string, strings } from '../../src/index.ts'
import { loadQuoteSnapshot } from './quotes.ts'
import { board, MAX_SYMBOLS, type QuoteSnapshot } from './schema.ts'

export const QUOTES_SURFACE_ID = 'market.quotes'
export interface QuotesOptions {
  loadQuotes?: (names: string[]) => Promise<QuoteSnapshot>
  now?: () => number
}

export function createQuotesPlugin({ now = Date.now, loadQuotes = names => loadQuoteSnapshot(names, { now }) }: QuotesOptions = {}) {
  let opens = 0
  return definePlugin({
    id: 'quotes',
    surfaces: {
      [QUOTES_SURFACE_ID]: defineView({
        title: '股市行情',
        intent: '查看指数或个股行情时，把点名的标的放进 symbols。没点名时省略 symbols，展示默认的三大指数。只看行情，不下单、不交易。',
        // 保留原工具的白名单、丢弃无效项和截断规则。
        inputMode: 'partial',
        input: {
          symbols: strings(string().maxLength(24)).describe(`名称或代码，例如 ["上证指数"]。最多查 ${MAX_SYMBOLS} 个，留空看默认指数`),
        },
        output: board,
        view: 'quotes',
        async resolve({ symbols = [] }) {
          const index = ++opens
          try {
            return { ...await loadQuotes(symbols), opens: index }
          } catch (error) {
            throw new AgenticError(502, CODES.domainError,
              `取行情失败，界面没有打开：${error instanceof Error ? error.message : String(error)}`)
          }
        },
      }),
    },
  })
}

export const QUOTES_SURFACE = createQuotesPlugin().surfaces[0]
export default createQuotesPlugin

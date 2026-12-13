import { defineCapability, defineTool } from '../../src/application.ts'
import { cleanDraft } from '../../src/draft.ts'
import { object, string, strings } from '../../src/schema.ts'
import { loadQuoteSnapshot } from './quotes.ts'
import { board, MAX_SYMBOLS, type QuoteSnapshot } from './schema.ts'

export const QUOTES_SURFACE_ID = 'market.quotes'
export interface QuotesOptions {
  loadQuotes?: (names: string[]) => Promise<QuoteSnapshot>
  now?: () => number
}

export function createQuotesCapability({ now = Date.now, loadQuotes = names => loadQuoteSnapshot(names, { now }) }: QuotesOptions = {}) {
  let opens = 0
  const input = object({
    symbols: strings(string().maxLength(24)).describe(`名称或代码，例如 ["上证指数"]。最多查 ${MAX_SYMBOLS} 个，留空看默认指数`),
  })
  return defineCapability({
    id: 'quotes',
    tools: [defineTool({
      id: 'greet_ui_market_quotes',
      description: '查看指数或个股行情时，把点名的标的放进 symbols。没点名时省略 symbols，展示默认的三大指数。只看行情，不下单、不交易。',
      resolver: {
        input: { fields: input.fields, parse: raw => input.parse(cleanDraft(input.fields, raw, 'partial')) },
        output: board,
        async resolve({ symbols = [] }) {
          const index = ++opens
          try {
            return { data: { ...await loadQuotes(symbols), opens: index } }
          } catch (error) {
            throw new Error(`取行情失败，界面没有打开：${error instanceof Error ? error.message : String(error)}`)
          }
        },
      },
      surface: { kind: 'view', id: QUOTES_SURFACE_ID, title: '股市行情', rendererId: 'quotes', dataSchema: board },
      toAgent: ({ asOf, quotes, missing, unresolved, skipped }) => ({
        asOf, quotes: quotes.map(({ name, price, changePct }) => ({ name, price, changePct })), missing, unresolved, skipped,
      }),
    })],
  })
}
export default createQuotesCapability

import { defineCapability, defineTool } from '../../src/application.ts'
import { cleanDraft } from '../../src/draft.ts'
import { object, string, strings, type Infer } from '../../src/schema.ts'
import { loadQuoteSnapshot } from './quotes.ts'
import { board, MAX_SYMBOLS, type QuoteSnapshot } from './schema.ts'
import { quotesOpenUIProgram, quotesOpenUIPrompt } from './openui.ts'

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
  const resolver = {
    input: { fields: input.fields, parse: (raw: Record<string, unknown>) => input.parse(cleanDraft(input.fields, raw, 'partial')) },
    output: board,
    async resolve({ symbols = [] }: { symbols?: string[] }) {
      const index = ++opens
      try {
        return { data: { ...await loadQuotes(symbols), opens: index } }
      } catch (error) {
        throw new Error(`取行情失败，界面没有打开：${error instanceof Error ? error.message : String(error)}`)
      }
    },
  }
  const toAgent = ({ asOf, quotes, missing, unresolved, skipped }: Infer<typeof board>) => ({
    asOf, quotes: quotes.map(({ name, price, changePct }) => ({ name, price, changePct })), missing, unresolved, skipped,
  })
  return defineCapability({
    id: 'quotes',
    tools: [
      defineTool({
        id: 'greet_ui_market_quotes',
        description: '查看指数或个股行情时，把点名的标的放进 symbols。没点名时省略 symbols，展示默认的三大指数。只看行情，不下单、不交易。',
        resolver,
        surface: { kind: 'view', id: QUOTES_SURFACE_ID, title: '股市行情', rendererId: 'quotes', dataSchema: board },
        toAgent,
      }),
      defineTool({
        id: 'quotes_openui_query',
        description: '查询指数或个股行情，并可在交互会话用指标、比较表和涨跌幅图展示。只读，不下单。',
        resolver, toAgent,
        answer: {
          prompt: (_schema, mode) => quotesOpenUIPrompt(mode),
          demo: {
            title: 'OpenUI 行情快照',
            question: '看一下三大指数现在的行情和涨跌幅',
            program: quotesOpenUIProgram,
            args: { symbols: ['上证指数', '深证成指', '创业板指'] },
          },
        },
        surface: {
          kind: 'view', id: 'market.openui', title: '行情快照',
          renderer: { type: 'openui' }, placement: 'conversation',
          dataSchema: board,
        },
      }),
    ],
  })
}
export default createQuotesCapability

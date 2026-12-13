import { boolean, decimal, integer, nullable, object, rows, string, strings, type Infer } from '../../src/schema.ts'

export const MAX_SYMBOLS = 8
const quote = object({
  symbol: string().required(), code: string().required(), name: string().required(),
  price: nullable(decimal()), prevClose: nullable(decimal()), open: nullable(decimal()),
  high: nullable(decimal()), low: nullable(decimal()), change: nullable(decimal()),
  changePct: nullable(decimal()), volume: nullable(decimal()), amount: nullable(decimal()),
  tradedAt: nullable(string()),
})

export const board = object({
  source: string().required(), asOf: string().required(), defaulted: boolean().required(),
  requested: strings().required(), quotes: rows(quote, 1, MAX_SYMBOLS),
  unresolved: strings().required(), missing: strings().required(), skipped: strings().required(),
  opens: integer().min(1).required(),
})
export type Quote = Infer<typeof quote>
export type QuoteSnapshot = Omit<Infer<typeof board>, 'opens'>

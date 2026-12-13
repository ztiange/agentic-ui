import { integer, object, rows, string, type Infer } from '../../src/schema.ts'

export const day = object({
  date: string().required(),
  condition: string().required(),
  icon: string().required(),
  high: integer().min(-100).max(70).required(),
  low: integer().min(-100).max(70).required(),
  rain: integer().min(0).max(100).required(),
  wind: integer().min(0).max(500).required(),
})

const fields = {
  city: string().required(),
  source: string().required(),
  updatedAt: string().required(),
  timezone: string().required(),
  days: rows(day, 1, 7),
}
export const snapshot = object(fields)
export const forecast = object({ ...fields, summary: string().required() })
export type Snapshot = Infer<typeof snapshot>
export type Day = Infer<typeof day>
export type Request = { city: string, days: number }

export function describeDay(item: Day) {
  return `${item.date} ${item.condition} ${item.low} 至 ${item.high}°C，降水概率 ${item.rain}%`
}

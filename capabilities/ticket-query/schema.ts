/** 两端共享的数据契约：查询工具的入参/出参与组件库的行结构。 */
import { integer, object, rows, string } from '../../src/schema.ts'

export const categories = ['全部', '发票', '支付', '物流']
export const dayOptions = [7, 30]

export const ticketRow = object({
  id: string().required(), title: string().required(),
  category: string().required(), createdAt: string().required(),
})

export const queryInput = object({
  days: integer().describe('时间范围天数，7 或 30，默认 7'),
  category: string().describe('工单类型：全部 / 发票 / 支付 / 物流，默认全部'),
})

export const queryOutput = object({
  rows: rows(ticketRow, 0, 100),
  totalCount: integer().required(),
  appliedDays: integer().required(),
  appliedCategory: string().required(),
})

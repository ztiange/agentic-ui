import { defineCapability, defineTool } from '../../src/application.ts'
import type { Infer } from '../../src/schema.ts'
import { categories, dayOptions, queryInput, queryOutput, type ticketRow } from './schema.ts'
import { QUERY_PROGRAM, ticketPrompt } from './prompt.ts'

interface TicketQueryDeps {
  tickets: { pending(actorId: string): Infer<typeof ticketRow>[] }
  now?: () => number
}

export const ticketFilters = {
  days: {
    label: '时间范围',
    options: dayOptions.map(days => ({ label: `近 ${days} 天`, value: days })),
  },
  category: {
    label: '工单类型',
    options: categories.map(category => ({ label: category, value: category })),
  },
} as const

export default function createTicketQueryCapability({ tickets, now = Date.now }: TicketQueryDeps) {
  const query = defineTool({
    id: 'tickets_query',
    description: '查询客服一组待处理工单，返回明细与总数。只读。',
    answer: {
      prompt: ticketPrompt,
      demo: {
        title: 'OpenUI 工单查询',
        question: '最近一个月有哪些发票类待处理工单？',
        program: QUERY_PROGRAM,
        args: { days: 30, category: '发票' },
      },
    },
    resolver: {
      input: queryInput, output: queryOutput,
      resolve: ({ days, category }, { actorId }) => {
        const appliedDays = days && dayOptions.includes(days) ? days : dayOptions[0]
        const appliedCategory = category && categories.includes(category) ? category : categories[0]
        const from = new Date(now() - (appliedDays - 1) * 86_400_000).toISOString().slice(0, 10)
        const rows = tickets.pending(actorId)
          .filter(row => row.createdAt >= from && (appliedCategory === categories[0] || row.category === appliedCategory))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        return { data: { rows: rows.slice(0, 100), totalCount: rows.length, appliedDays, appliedCategory } }
      },
    },
    toAgent: data => ({ ...data, rows: data.rows.slice(0, 20) }),
    surface: {
      kind: 'view',
      id: 'tickets.query',
      title: '待处理工单',
      dataSchema: queryOutput,
      renderer: { type: 'openui' },
      placement: 'conversation',
      filters: ticketFilters,
      rowLinks: [{
        id: 'open-ticket',
        label: '打开办理',
        source: 'rows',
        targetTool: 'ticket_open',
        argsFromRow: { ticketId: 'id' },
      }],
    },
  })
  return defineCapability({ id: 'ticket-query', tools: [query] })
}

import { defineAction, defineCapability, defineTool, type Binding, type ExecuteResult,
  type ReadContext, type WriteContext } from '../../src/application.ts'
import { object, type Infer } from '../../src/schema.ts'
import { decision, note, receipt, ticket, ticketInput, type Ticket } from './schema.ts'

const noteInput = object({ note: note.required() })
const triageInput = object({ note, decision: decision.required() })
type Material = Infer<typeof noteInput> | Infer<typeof triageInput>

export interface TicketService {
  read(id: string | undefined, context: ReadContext): Promise<{ data: Ticket, binding: Binding }>
  write(material: Material, context: WriteContext): Promise<ExecuteResult<Infer<typeof receipt>>>
}

export function createTicketsCapability({ tickets }: { tickets: TicketService }) {
  const addNote = defineAction({
    id: 'addNote', label: '保存备注',
    inputFrom: fields => noteInput.parse(fields),
    executor: { input: noteInput, output: receipt, execute: (input, ctx) => tickets.write(input, ctx) },
  })
  const triage = defineAction({
    id: 'triage', label: '提交分诊',
    inputFrom: fields => triageInput.parse(fields),
    executor: { input: triageInput, output: receipt, execute: (input, ctx) => tickets.write(input, ctx) },
  })
  const open = defineTool({
    id: 'ticket_open', description: '打开工单详情和办理表单，可建议备注。分诊结果由用户选择。',
    resolver: {
      input: ticketInput, output: ticket,
      resolve: (input, ctx) => tickets.read(input.ticketId, ctx),
    },
    surface: {
      kind: 'form', id: 'ticket.detail', rendererId: 'ticket', title: '工单办理',
      dataSchema: ticket, fields: object({ note, decision }), agentFields: ['note'],
      readable: ['/note', '/decision'],
      suggestible: ['/note'],
      dependencies: { '/note': [] },
      actions: [addNote, triage],
    },
    toAgent: ({ id, title, state, description }) => ({ id, title, state, description }),
  })
  return defineCapability({ id: 'tickets', tools: [open] })
}

export default createTicketsCapability

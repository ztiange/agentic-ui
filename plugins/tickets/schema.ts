import { object, string, strings, oneOf, type Infer } from '../../src/schema.ts'

export const ticketInput = object({ ticketId: string().describe('工单号，例如 T-1001。已进入待办时可省略') })
export const ticket = object({
  id: string().required(), title: string().required(), description: string().required(),
  notes: strings().required(), state: oneOf('pending', 'accepted', 'rejected').required(),
})
export const note = string().maxLength(500)
export const decision = oneOf('accepted', 'rejected')
export const receipt = object({ id: string().required(), message: string().required() })
export type Ticket = Infer<typeof ticket>

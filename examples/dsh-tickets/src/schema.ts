import { object, string } from '@agentic-ui/sdk/schema'

export const detail = object({ ticket: string().required(), title: string().required() })
export const note = object({ note: string().maxLength(500) })

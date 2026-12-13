import { integer, object, string } from '../../src/schema.ts'

export const greeting = object({
  message: string().required(),
  name: string().maxLength(40),
  opens: integer().min(1).required(),
  at: string().required(),
})

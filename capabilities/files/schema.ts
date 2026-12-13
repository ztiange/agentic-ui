import { boolean, integer, object, oneOf, rows, string, strings, type Infer } from '../../src/schema.ts'

export const MAX_ENTRIES = 200
const entry = object({
  name: string({ trim: false }).required(),
  kind: oneOf('dir', 'file').required(),
  rel: string({ trim: false }).required(),
  size: integer().min(0),
  modifiedAt: string(),
})

export const listing = object({
  root: string({ trim: false }).required(),
  rootPath: string({ trim: false }).required(),
  path: string({ trim: false }).required(),
  ext: strings().required(),
  entries: rows(entry, 0, MAX_ENTRIES),
  total: integer().min(0).required(),
  truncated: boolean().required(),
  at: string().required(),
})
export type FileEntry = Infer<typeof entry>

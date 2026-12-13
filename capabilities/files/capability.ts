import { basename, resolve } from 'node:path'
import { defineCapability, defineTool } from '../../src/application.ts'
import { object, string, strings } from '../../src/schema.ts'
import { listing } from './schema.ts'
import { listFiles } from './service.ts'

export type { FileEntry } from './schema.ts'
export const FILES_SURFACE_ID = 'files.browse'
export interface FilesOptions {
  root?: string
  now?: () => number
}
export function createFilesCapability(options: FilesOptions = {}) {
  const root = resolve(options.root ?? process.cwd())
  const now = options.now ?? Date.now
  return defineCapability({
    id: 'files',
    tools: [defineTool({
      id: 'greet_ui_files_browse',
      description: '列出项目目录，可按扩展名筛选文件。省略 path 时查看项目根。只读目录信息，不读文件内容。',
      resolver: {
        input: object({
          path: string().maxLength(200).describe('相对项目根的目录，例如 src'),
          ext: strings(string().maxLength(16)).describe('扩展名，例如 ["ts","tsx"]，目录始终列出'),
        }),
        output: listing,
        async resolve({ path = '', ext = [] }) {
          const files = await listFiles(root, path, ext)
          return { data: { ...files, root: basename(root) || root, rootPath: root, at: new Date(now()).toISOString() } }
        },
      },
      surface: { kind: 'view', id: FILES_SURFACE_ID, title: '文件浏览', rendererId: 'files',
        selection: { noun: '文件', max: 20 }, dataSchema: listing },
      toAgent: ({ path, total, truncated }) => ({ path, total, truncated }),
    })],
  })
}
export default createFilesCapability

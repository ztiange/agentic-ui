// @ts-check
/**
 * 文件浏览插件：一个面（`files.browse`），列出项目内某个目录的文件，可按扩展名过滤。
 *
 * 这是「插件式演化」的试金石：整个页面只落在这个目录加三处装配登记里，框架一行没改。
 *
 * - 只读：不删、不改、不建任何文件；`lands` 写明没有落锤动作；
 * - 域内自守：即便模型传了 `../../etc` 这类路径，也在插件内按 `root` 拒绝，不指望宿主兜底；
 * - 「当前目录」= 装配时传入的 `root`（dev 与 DSH 都传项目根，不依赖进程 cwd）；
 * - 重目录（`node_modules`、`.git`、构建产物）默认不出现在列表里；明确把 `path` 指进去仍可查看。
 */
import { readdir, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { AgenticError, CODES } from '../../src/index.mjs'

/** 面 id：工具名 `greet_ui_files_browse` 与 navigate 事件里的 `surface` 都从它派生。 */
export const FILES_SURFACE_ID = 'files.browse'

/** 一页最多列多少条：超过就截断并在页面上说明，不悄悄吞。 */
const MAX_ENTRIES = 200
/** 默认不列的目录名（明确把 path 指进去时不受限）。 */
const SKIP_DIRS = new Set(['node_modules', '.git', 'target', 'dist', 'build'])

/**
 * 面声明：两个可选参数（目录、扩展名），零草稿、零落锤。
 * @type {import('../../src/registry.mjs').Surface}
 */
export const FILES_SURFACE = {
  id: FILES_SURFACE_ID,
  title: '文件浏览',
  intent:
    '用户想看项目里有哪些文件、某个目录下有什么、只要某类文件（例如「mjs 文件」「tsx 文件」）时打开：' +
    '把目录放进 path（相对项目根，缺省看项目根），把扩展名放进 ext（不带点）。只看不改，不读文件内容。',
  kind: 'view',
  scope: 'page',
  params: [
    {
      name: 'path',
      type: 'string',
      description: '相对项目根的目录，例如 "src"、"plugins/quotes"；用户没说目录就整个省略，不要猜。',
      maxLength: 200,
    },
    {
      name: 'ext',
      type: 'array',
      description: '只列这些扩展名的文件（不带点），例如 ["mjs","tsx"]；用户没指定类型就整个省略。目录始终列出。',
      items: {
        name: 'ext',
        type: 'string',
        description: '一个扩展名，不带点，例如 "mjs"。',
        maxLength: 16,
      },
    },
  ],
  draft: null,
  // 人可以把文件「添加到对话」：成为会话上下文，随下一条消息带入一次；只指认，不读内容
  selection: { noun: '文件', max: 20 },
  lands: '只读一面：没有任何落锤动作，不修改、不删除、不新建任何文件',
}

/**
 * @typedef {object} FilesOptions
 * @property {string} [root] 浏览根：路径一律相对它解析、也不允许逃出它；缺省为进程 cwd
 * @property {() => number} [now]
 */

/**
 * @typedef {{ name: string, kind: 'dir'|'file', rel: string, size?: number, modifiedAt?: string }} FileEntry
 */

/**
 * 建文件浏览插件。
 * @param {FilesOptions} [options]
 * @returns {import('../../src/plugin.mjs').SurfacePlugin}
 */
export function createFilesPlugin(options = {}) {
  const root = resolve(options.root ?? process.cwd())
  const now = options.now ?? (() => Date.now())

  return {
    id: 'files',
    surfaces: [FILES_SURFACE],
    /** 面 → 页面目标；文件清单随目标一起交给壳。参数已由 host 按登记清洗过。 */
    resolveTarget: async ({ params }) => {
      const sub = typeof params?.path === 'string' ? params.path.trim() : ''
      const exts = new Set(
        (Array.isArray(params?.ext) ? params.ext : [])
          .map((item) => String(item).toLowerCase().replace(/^\./, ''))
          .filter((item) => item !== ''),
      )

      // 1. 解析路径并核对仍在 root 内；`../` 与绝对路径都在这里被拒，不指望宿主
      const dir = resolve(root, sub === '' ? '.' : sub)
      const rel = relative(root, dir)
      if (rel.startsWith('..') || isAbsolute(rel)) {
        throw new AgenticError(400, CODES.domainError, `只能看项目根内的目录：${sub}`)
      }

      // 2. 读目录；读不到就整次失败，不打开空页面冒充「没有文件」
      /** @type {import('node:fs').Dirent[]} */
      let dirents
      try {
        dirents = await readdir(dir, { withFileTypes: true })
      } catch (error) {
        const code = String(/** @type {any} */ (error)?.code ?? 'error')
        throw new AgenticError(404, CODES.domainError, `读不到目录「${sub || '.'}」（${code}）`)
      }

      // 3. 逐项收集：目录始终列出（供导航），文件按 ext 过滤并补大小与修改时间
      const label = rel === '' ? '.' : rel.split(sep).join('/')
      /** @type {FileEntry[]} */
      const entries = []
      for (const dirent of sortDirents(dirents)) {
        if (dirent.isDirectory()) {
          if (SKIP_DIRS.has(dirent.name)) continue
          entries.push({ name: dirent.name, kind: 'dir', rel: relOf(label, dirent.name) })
          continue
        }
        if (!dirent.isFile()) continue // 符号链接与其它类型不列，避免环
        if (exts.size > 0 && !exts.has(extOf(dirent.name))) continue
        try {
          const info = await stat(join(dir, dirent.name))
          entries.push({
            name: dirent.name,
            kind: 'file',
            rel: relOf(label, dirent.name),
            size: info.size,
            modifiedAt: info.mtime.toISOString(),
          })
        } catch {
          // 恰好被删掉的条目：跳过，不因为一个文件失败整页
        }
      }

      const truncated = entries.length > MAX_ENTRIES
      return {
        kind: 'page',
        view: 'files',
        params: {
          root: basename(root),
          // 绝对根：视图提交「添加到对话」时用 rel 拼出可定位的 id，模型读文件不靠猜
          rootPath: root,
          path: label,
          ext: [...exts],
          entries: truncated ? entries.slice(0, MAX_ENTRIES) : entries,
          total: entries.length,
          truncated,
          at: new Date(now()).toISOString(),
        },
      }
    },
  }
}

/**
 * 目录在前，各自按名称排；同一目录两次打开的顺序一致。
 * @param {import('node:fs').Dirent[]} dirents
 */
function sortDirents(dirents) {
  return [...dirents].sort((a, b) => {
    const dirA = a.isDirectory() ? 0 : 1
    const dirB = b.isDirectory() ? 0 : 1
    if (dirA !== dirB) return dirA - dirB
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

/**
 * 小写扩展名（不带点）；没有扩展名返回空串。
 * @param {string} name
 */
function extOf(name) {
  const index = name.lastIndexOf('.')
  return index <= 0 || index === name.length - 1 ? '' : name.slice(index + 1).toLowerCase()
}

/**
 * 条目相对项目根的路径（统一正斜杠，页面直接显示）。
 * @param {string} dirLabel
 * @param {string} name
 */
function relOf(dirLabel, name) {
  return dirLabel === '.' ? name : `${dirLabel}/${name}`
}

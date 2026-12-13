import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { AgenticError, CODES } from '../../src/protocol.ts'
import { MAX_ENTRIES, type FileEntry } from './schema.ts'

const SKIP_DIRS = new Set(['node_modules', '.git', 'target', 'dist', 'build'])

function outside(rel: string) {
  return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)
}

export async function listFiles(root: string, sub: string, extensions: string[]) {
  const exts = new Set(extensions.map(item => item.toLowerCase().replace(/^\./, '')).filter(Boolean))
  // 1. 解析路径并核对仍在 root 内；`../` 与绝对路径都在这里被拒，不指望宿主
  const dir = resolve(root, sub === '' ? '.' : sub)
  const rel = relative(root, dir)
  if (isAbsolute(sub) || outside(rel)) {
    throw new AgenticError(400, CODES.domainError, `只能看项目根内的目录：${sub}`)
  }

  // 2. 读目录；读不到就整次失败，不打开空页面冒充「没有文件」
  let resolvedDir: string
  let dirents: import('node:fs').Dirent[]
  try {
    const [base, resolved] = await Promise.all([realpath(root), realpath(dir)])
    if (outside(relative(base, resolved))) throw new AgenticError(400, CODES.domainError, '只能看项目根内的目录')
    resolvedDir = resolved
    dirents = await readdir(resolved, { withFileTypes: true })
  } catch (error) {
    if (error instanceof AgenticError) throw error
    const code = (error as NodeJS.ErrnoException).code ?? 'error'
    throw new AgenticError(404, CODES.domainError, `读不到目录「${sub || '.'}」（${code}）`)
  }

  // 3. 逐项收集：目录始终列出（供导航），文件按 ext 过滤并补大小与修改时间
  const label = rel === '' ? '.' : rel.split(sep).join('/')
  const entries: FileEntry[] = []
  for (const dirent of sortDirents(dirents)) {
    if (dirent.isDirectory()) {
      if (SKIP_DIRS.has(dirent.name)) continue
      entries.push({ name: dirent.name, kind: 'dir', rel: relOf(label, dirent.name) })
      continue
    }
    if (!dirent.isFile()) continue // 符号链接与其它类型不列，避免环
    if (exts.size > 0 && !exts.has(extOf(dirent.name))) continue
    try {
      const info = await lstat(join(resolvedDir, dirent.name))
      if (!info.isFile()) continue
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
    path: label, ext: [...exts], entries: entries.slice(0, MAX_ENTRIES),
    total: entries.length, truncated,
  }
}

/**
 * 目录在前，各自按名称排；同一目录两次打开的顺序一致。
 */
function sortDirents(dirents: import('node:fs').Dirent[]) {
  return [...dirents].sort((a, b) => {
    const dirA = a.isDirectory() ? 0 : 1
    const dirB = b.isDirectory() ? 0 : 1
    if (dirA !== dirB) return dirA - dirB
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

/**
 * 小写扩展名（不带点）；没有扩展名返回空串。
 */
function extOf(name: string) {
  const index = name.lastIndexOf('.')
  return index <= 0 || index === name.length - 1 ? '' : name.slice(index + 1).toLowerCase()
}

/**
 * 条目相对项目根的路径（统一正斜杠，页面直接显示）。
 */
function relOf(dirLabel: string, name: string) {
  return dirLabel === '.' ? name : `${dirLabel}/${name}`
}

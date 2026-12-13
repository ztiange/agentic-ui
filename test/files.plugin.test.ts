/**
 * 文件浏览插件：面自守一条「root 之内只看不改」的线。
 *
 * 这组测试盯三件事：
 * - 列的条目可预期：目录在前、按名排序，文件带大小与修改时间；
 * - `ext` 过滤只作用于文件，目录始终列出（否则没法导航）；
 * - 越界路径与不存在的目录都在插件内被拒，不指望宿主兜底。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FILES_SURFACE, FILES_SURFACE_ID, createFilesPlugin } from '../plugins/files/plugin.ts'

/**
 * 造一棵临时目录树：
 *
 *   <root>/src/a.mjs
 *   <root>/src/b.tsx
 *   <root>/src/sub/c.mjs
 *   <root>/node_modules/pkg.json   ← 默认不列
 */
async function makeTree() {
  const root = await mkdtemp(join(tmpdir(), 'agenticui-files-'))
  await mkdir(join(root, 'src', 'sub'), { recursive: true })
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await writeFile(join(root, 'src', 'a.mjs'), 'export const a = 1\n')
  await writeFile(join(root, 'src', 'b.tsx'), 'export const b = 2\n')
  await writeFile(join(root, 'src', 'sub', 'c.mjs'), 'export const c = 3\n')
  await writeFile(join(root, 'node_modules', 'pkg.json'), '{}\n')
  return root
}

async function resolve(root: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const plugin = createFilesPlugin({ root })
  return  (plugin.resolveTarget({
    sessionId: 's-1',
    surface: FILES_SURFACE,
    params,
    binding: null,
    detail: null,
  }) as Record<string, any>)
}

test('files：列目录，目录在前、文件带大小与修改时间（UC：只读浏览）', async () => {
  const root = await makeTree()
  try {
    // 1. 打开 src
    const target = await resolve(root, { path: 'src' })

    // 2. 目标是 pages/files 面，view 名固定
    assert.equal(target.kind, 'page')
    assert.equal(target.view, 'files')
    assert.equal(target.params.path, 'src')

    // 3. 目录在前（sub），文件按名排序（a.mjs、b.tsx），node_modules 不在 src 下不受影响
    const names = target.params.entries.map(( entry: any) => entry.name)
    assert.deepEqual(names, ['sub', 'a.mjs', 'b.tsx'])
    const file = target.params.entries.find(( entry: any) => entry.name === 'a.mjs')
    assert.equal(file.kind, 'file')
    assert.equal(typeof file.size, 'number')
    assert.match(String(file.modifiedAt), /^\d{4}-\d{2}-\d{2}T/)
    assert.equal(file.rel, 'src/a.mjs')

    // 4. rootPath 是绝对根：视图用 rel 拼出「添加到对话」的定位 id，模型据此读文件
    assert.equal(target.params.rootPath, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('files：ext 只过滤文件，目录始终列出（UC：按类型看文件）', async () => {
  const root = await makeTree()
  try {
    // 1. 只要 mjs
    const target = await resolve(root, { path: 'src', ext: ['mjs'] })

    // 2. 目录 sub 仍在；b.tsx 被滤掉
    const names = target.params.entries.map(( entry: any) => entry.name)
    assert.deepEqual(names, ['sub', 'a.mjs'])
    assert.deepEqual(target.params.ext, ['mjs'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('files：顶层列目录时默认不列 node_modules（UC：默认列表）', async () => {
  const root = await makeTree()
  try {
    const target = await resolve(root, {})
    const names = target.params.entries.map(( entry: any) => entry.name)
    assert.deepEqual(names, ['src'])
    assert.equal(target.params.path, '.')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('files：越界路径 → 拒绝打开（尝试 ../ → 应被拒绝）', async () => {
  const root = await makeTree()
  try {
    // 1. 尝试逃出 root
    const error = await resolve(root, { path: '../' }).then(
      () => null,
      ( err: any) => err,
    )

    // 2. 被插件拒绝，带上可读原因
    assert.ok(error !== null, '越界路径必须被拒绝')
    assert.equal(error.status, 400)
    assert.match(String(error.message), /项目根内/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('files：目录不存在 → 整次失败，不打开空页面（尝试 no-such-dir → 应被拒绝）', async () => {
  const root = await makeTree()
  try {
    const error = await resolve(root, { path: 'no-such-dir' }).then(
      () => null,
      ( err: any) => err,
    )
    assert.ok(error !== null, '不存在的目录必须被拒绝')
    assert.equal(error.status, 404)
    assert.match(String(error.message), /读不到目录/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('files：面 id 与登记一致，工具名可从命名空间派生', () => {
  assert.equal(FILES_SURFACE.id, FILES_SURFACE_ID)
  assert.equal(FILES_SURFACE.draft, null)
  assert.equal(FILES_SURFACE.scope, 'page')
})

test('files：声明可选中文件（添加到对话），上限 20', () => {
  assert.deepEqual(FILES_SURFACE.selection, { noun: '文件', max: 20 })
})

test('files：根目录外的符号链接和绝对路径被拒绝，空目录与原始文件名可以往返', async t => {
  const root = await makeTree()
  const outside = await makeTree()
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  })
  await symlink(outside, join(root, 'link'), 'dir')
  await assert.rejects(resolve(root, { path: 'link/src' }), /项目根内/)
  await assert.rejects(resolve(root, { path: join(root, 'src') }), /项目根内/)
  await mkdir(join(root, 'empty'))
  assert.deepEqual((await resolve(root, { path: 'empty' })).params.entries, [])
  await writeFile(join(root, 'empty', ' a.ts '), '')
  const file = (await resolve(root, { path: 'empty' })).params.entries[0]
  assert.equal(file.name, ' a.ts ')
  assert.equal(file.rel, 'empty/ a.ts ')
})

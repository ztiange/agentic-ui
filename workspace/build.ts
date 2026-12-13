/** 构建期只从启用清单派生浏览器入口，禁止把服务端的 capability.ts 打进客户端。 */
import { build, type BuildOptions } from 'esbuild'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { validateRenderers } from '../src/renderer-check.ts'
import type { Renderer } from '../src/client.ts'
import { collectApplications } from '../src/runtime/catalog.ts'
import { loadApplications } from './catalog.ts'

const here = new URL('./', import.meta.url)

export async function browserBundle(options: BuildOptions) {
  const { outputFiles, metafile } = await build({
    bundle: true, platform: 'browser', jsx: 'automatic', target: 'es2022', charset: 'utf8',
    define: { 'process.env.NODE_ENV': '"production"' },
    // 链接其他工程时也只使用宿主的 React 实例。DSH 由模块加载器提供 React。
    alias: options.external ? undefined : { react: dirname(createRequire(import.meta.url).resolve('react/package.json')) },
    ...options, write: false, metafile: true,
  })
  for (const path of Object.keys(metafile.inputs)) {
    if (/(^|\/)capabilities\/[^/]+\/(?!client(?:\/|\.tsx?$)|schema\.ts$|.*\.tsx$|.*\.client\.ts$|view\.mjs$)/.test(path) ||
        /(^|\/)src\/((index|runtime|http|application|invariants)\.ts$|task-driver\.ts|runtime\/)/.test(path) ||
        /(^|\/)workspace\/(run|compose|catalog|build|tasks|mock-tickets)\.ts$/.test(path)) {
      throw new Error(`浏览器禁止引入服务端模块 ${path}`)
    }
  }
  for (const output of Object.values(metafile.outputs)) {
    for (const dependency of output.imports) {
      if (dependency.external && !['react', 'react/jsx-runtime'].includes(dependency.path)) {
        throw new Error(`不支持的外部依赖 ${dependency.path}`)
      }
    }
  }
  return outputFiles[0].text
}

export async function generateRegistry(workspace = here) {
  const createApplications = await loadApplications(workspace)
  const applications = createApplications(() => ({ root: fileURLToPath(new URL('../', workspace)) }))
  const catalog = collectApplications(applications)
  const imports: string[] = []
  const entries: string[] = []
  const declarations: string[] = []
  for (const app of applications) {
    const name = createApplications.packages.get(app)
    if (name) {
      const symbol = 'application' + imports.length
      imports.push(`import ${symbol} from '${name}/renderers'`)
      declarations.push(`declare module '${name}/renderers' {
  const groups: Record<string, import('../../src/client.ts').Renderer[]>
  export default groups
}`)
      for (const { id } of app.capabilities) {
        entries.push(`  '${id}': ${symbol}['${id}'] ?? [],`)
      }
      continue
    }
    for (const { id } of app.capabilities) {
      const typed = [...catalog.renderers.get(id)!.keys()]
      if (!typed.length) continue
      const dir = `../capabilities/${id}`
      const candidates = ['client.tsx', 'client.ts'].filter(file => existsSync(new URL(`${dir}/${file}`, workspace)))
      if (!candidates.length) throw new Error(`能力 ${id} 缺少视图 ${typed.join(', ')} 的客户端入口 client.tsx 或 client.ts`)
      if (candidates.length > 1) throw new Error(`能力 ${id} 存在两个客户端入口`)
      const symbol = 'capability' + imports.length
      imports.push(`import ${symbol} from '../${dir}/${candidates[0]}'`)
      entries.push(`  '${id}': [${symbol}].flat(),`)
    }
  }
  const source = [
    '/// <reference path="./packages.d.ts" />',
    "import type { Renderer } from '../../src/client.ts'",
    ...imports,
    'export const groups: Record<string, Renderer[]> = {', ...entries, '}',
    'export const renderers = Object.values(groups).flat()',
  ].join('\n') + '\n'

  // 执行客户端声明来比对两端契约，不挂载组件，也不执行 resolver。
  const directory = new URL('build/', workspace)
  await mkdir(directory, { recursive: true })
  const code = await browserBundle({
    stdin: { contents: source, loader: 'ts', resolveDir: fileURLToPath(directory) }, format: 'esm',
  })
  const { groups }: { groups: Record<string, Renderer[]> } =
    await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  validateRenderers(applications, groups, catalog)
  await writeFile(new URL('packages.d.ts', directory), declarations.join('\n'))
  await writeFile(new URL('registry.ts', directory), source)
  return { applications, groups }
}

export async function buildWorkspace() {
  await generateRegistry()
  const code = await browserBundle({
    entryPoints: [fileURLToPath(new URL('render/mount.ts', here))],
    format: 'esm', minify: true,
  })
  await writeFile(new URL('build/views.js', here), code)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await buildWorkspace()
}

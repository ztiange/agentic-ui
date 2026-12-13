/** 构建期只从启用清单派生浏览器入口，禁止把服务端的 plugin.ts 打进客户端。 */
import { build, type BuildOptions } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import type { Renderer } from '../src/client.ts'
import { collectPlugins } from '../src/plugin.ts'
import { loadPlugins } from './catalog.ts'

const here = new URL('./', import.meta.url)

export async function browserBundle(options: BuildOptions) {
  const { outputFiles, metafile } = await build({
    bundle: true, platform: 'browser', jsx: 'automatic', target: 'es2022', charset: 'utf8',
    define: { 'process.env.NODE_ENV': '"production"' },
    ...options, write: false, metafile: true,
  })
  for (const path of Object.keys(metafile.inputs)) {
    if (/(^|\/)plugins\/[^/]+\/(?!client(?:\/|\.tsx?$)|schema\.ts$|.*\.tsx$|.*\.client\.ts$|view\.mjs$)/.test(path) ||
        /(^|\/)src\/((index|runtime|host|http|plugin|dsl|invariants)\.ts$|workflow\/)/.test(path) ||
        /(^|\/)workspace\/(run|compose|catalog|build)\.ts$/.test(path)) {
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
  const createPlugins = await loadPlugins(workspace)
  const plugins = createPlugins({ root: fileURLToPath(new URL('../', workspace)) })
  collectPlugins(plugins)
  const imports: string[] = []
  const entries: string[] = []
  const legacy: string[] = []
  const owners = new Map<string, string>()
  for (const { id, renderers } of plugins) {
    if (!renderers || !Object.keys(renderers).length) throw new Error(`插件 ${id} 未声明视图`)
    const typed: string[] = []
    for (const [view, schema] of Object.entries(renderers)) {
      if (owners.has(view)) throw new Error(`视图 ${view} 重名，归属 ${owners.get(view)} 和 ${id}`)
      owners.set(view, id)
      if (schema) typed.push(view)
      else legacy.push(view)
    }
    if (!typed.length) continue
    const dir = `../plugins/${id}`
    const candidates = ['client.tsx', 'client.ts'].filter(file => existsSync(new URL(`${dir}/${file}`, workspace)))
    if (!candidates.length) throw new Error(`插件 ${id} 缺少视图 ${typed.join(', ')} 的客户端入口 client.tsx 或 client.ts`)
    if (candidates.length > 1) throw new Error(`插件 ${id} 存在两个客户端入口`)
    const symbol = 'plugin' + imports.length
    imports.push(`import ${symbol} from '../${dir}/${candidates[0]}'`)
    entries.push(`  '${id}': [${symbol}].flat(),`)
  }
  const source = [
    "import type { Renderer } from '../../src/client.ts'",
    ...imports,
    'export const groups: Record<string, Renderer[]> = {', ...entries, '}',
    'export const renderers = Object.values(groups).flat()',
    `export const legacy: string[] = ${JSON.stringify(legacy)}`,
  ].join('\n') + '\n'

  // 执行客户端声明来比对两端契约，不挂载组件，也不执行 resolver。
  const directory = new URL('build/', workspace)
  await mkdir(directory, { recursive: true })
  const code = await browserBundle({
    stdin: { contents: source, loader: 'ts', resolveDir: fileURLToPath(directory) }, format: 'esm',
  })
  const { groups }: { groups: Record<string, Renderer[]> } =
    await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  for (const plugin of plugins) {
    const clients = groups[plugin.id] ?? []
    const matched = new Set<string>()
    for (const renderer of clients) {
      const view = renderer.id
      if (matched.has(view)) throw new Error(`插件 ${plugin.id} 重复注册视图 ${view}`)
      const output = plugin.renderers?.[view]
      if (!output) throw new Error(`插件 ${plugin.id} 未声明视图 ${view}`)
      if (typeof renderer.render !== 'function' || !isDeepStrictEqual(output.fields, renderer.schema?.fields)) {
        throw new Error(`插件 ${plugin.id} 的视图 ${view} 输出契约不一致`)
      }
      for (const example of renderer.examples) {
        const surface = plugin.surfaces.find(item => item.id === example.surfaceId)
        if (!surface?.inputSchema) throw new Error(`插件 ${plugin.id} 的示例引用了未声明的面 ${example.surfaceId}`)
        if (example.queryTool && example.queryTool !== surface.queryTool) throw new Error(`示例查询工具与 ${surface.id} 不符`)
        surface.inputSchema.parse(example.args)
      }
      matched.add(view)
    }
    for (const [view, schema] of Object.entries(plugin.renderers ?? {})) {
      if (schema && !matched.has(view)) throw new Error(`插件 ${plugin.id} 缺少视图 ${view}`)
    }
  }
  await writeFile(new URL('registry.ts', directory), source)
  return { plugins, groups }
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

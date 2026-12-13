/** 构建期只从启用清单派生浏览器入口，禁止把服务端的 plugin.ts 打进客户端。 */
import { build, type BuildOptions } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import type { Renderer } from '../src/client.ts'
import { collectPlugins } from '../src/runtime/catalog.ts'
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
        /(^|\/)src\/((index|runtime|http|plugin|invariants)\.ts$|task-driver\.ts|runtime\/)/.test(path) ||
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
  const createPlugins = await loadPlugins(workspace)
  const plugins = createPlugins({ root: fileURLToPath(new URL('../', workspace)) })
  const catalog = collectPlugins(plugins)
  const imports: string[] = []
  const entries: string[] = []
  const owners = new Map<string, string>()
  for (const { id } of plugins) {
    const renderers = Object.fromEntries(catalog.renderers.get(id)!)
    if (!Object.keys(renderers).length) continue
    const typed: string[] = []
    for (const view of Object.keys(renderers)) {
      if (owners.has(view)) throw new Error(`视图 ${view} 重名，归属 ${owners.get(view)} 和 ${id}`)
      owners.set(view, id)
      typed.push(view)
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
    const declared = catalog.renderers.get(plugin.id)!
    const clients = groups[plugin.id] ?? []
    const matched = new Set<string>()
    for (const renderer of clients) {
      const view = renderer.id
      if (matched.has(view)) throw new Error(`插件 ${plugin.id} 重复注册视图 ${view}`)
      const output = declared.get(view)
      if (!output) throw new Error(`插件 ${plugin.id} 未声明视图 ${view}`)
      if (typeof renderer.render !== 'function' || !isDeepStrictEqual(output.fields, renderer.schema?.fields)) {
        throw new Error(`插件 ${plugin.id} 的视图 ${view} 输出契约不一致`)
      }
      for (const example of renderer.examples) {
        const tool = plugin.tools.find(item => item.surface?.id === example.surfaceId && item.surface.rendererId === view)
        if (!tool) throw new Error(`插件 ${plugin.id} 的示例引用了未声明的面 ${example.surfaceId}`)
        if (example.queryTool && !plugin.tools.some(t => !t.surface && t.id === example.queryTool && t.resolver === tool.resolver)) throw new Error(`示例查询工具与 ${example.surfaceId} 不符`)
        tool.resolver.input.parse(example.args)
      }
      matched.add(view)
    }
    for (const [view, schema] of declared) {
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

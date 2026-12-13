#!/usr/bin/env node
/** 从业务工程根目录运行。只在构建阶段需要 SDK 和 esbuild。 */
import { createRequire } from 'node:module'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { validateRenderers } from './lib/renderer-check.js'

const { build } = createRequire(resolve('package.json'))('esbuild')
const { name, type, exports: entries, dsh } = JSON.parse(await readFile('package.json', 'utf8'))
if (type !== 'module' || typeof name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) {
  throw new Error('需要 ESM 包，包名形如 dsh-tickets 或 @org/dsh-tickets')
}
for (const [key, path] of Object.entries({
  '.': './lib/host.js', './client': './lib/client.js',
  './application': './lib/application.js', './renderers': './lib/renderers.js',
  './cordis.patch.yml': './cordis.patch.yml', './package.json': './package.json',
})) {
  if (entries?.[key] !== path) throw new Error('package.json 需要 exports[' + key + '] = ' + path)
}
if (dsh?.bundle?.patch !== './cordis.patch.yml' || dsh?.client?.platform !== 'web' ||
    !dsh.client.inject?.includes('dsh-agenticui-workspace')) {
  throw new Error('需要声明 DSH patch、web 客户端和 dsh-agenticui-workspace 依赖')
}

const common = { bundle: true, target: 'es2022', charset: 'utf8', format: 'esm' }
const browser = { ...common, platform: 'browser', jsx: 'automatic', external: ['react', 'react/jsx-runtime'] }
await mkdir('lib', { recursive: true })
await build({ ...common, platform: 'node', entryPoints: ['src/application.ts'], outfile: 'lib/application.js' })
const { metafile } = await build({
  ...browser, entryPoints: ['src/renderers.tsx'], outfile: 'lib/renderers.js', metafile: true,
})
if (Object.hasOwn(metafile.inputs, 'src/application.ts')) throw new Error('浏览器禁止引入 src/application.ts')
for (const dependency of metafile.outputs['lib/renderers.js'].imports) {
  if (dependency.external && !browser.external.includes(dependency.path)) {
    throw new Error('DSH 客户端不支持外部依赖 ' + dependency.path)
  }
}

// 构建时只调用同步工厂，校验视图、输入示例与输出契约，不执行工具。
const load = async path => (await import(pathToFileURL(resolve(path)).href)).default
const createApplication = await load('lib/application.js')
const application = createApplication()
validateRenderers([application], await load('lib/renderers.js'))

const appId = JSON.stringify(application.id)
const plugin = JSON.stringify(name)
const header = `export const name = ${plugin}
export const inject = ['agenticUI']
`
const host = `import createApplication from './application.js'
${header}
export function apply(ctx) {
  const application = createApplication()
  if (application.id !== ${appId}) throw new Error('应用 ID 与打包时不一致')
  ctx.effect(() => ctx.agenticUI.registerApplication(application), name)
}
`
const client = `import groups from './lib/renderers.js'
${header}
export function apply(ctx) {
  ctx.effect(() => ctx.agenticUI.registerRenderers(${appId}, Object.values(groups).flat()), name)
}
`
const { outputFiles } = await build({
  ...browser, format: 'cjs', write: false, stdin: { contents: client, resolveDir: process.cwd() },
})
const wrapped = `window.__ModuleLoader__.load({
  id: ${plugin},
  factory: (require) => {
    const module = { exports: {} }
${outputFiles[0].text}
    return module.exports
  }
})
`
await Promise.all([
  writeFile('lib/host.js', host),
  writeFile('lib/client.js', wrapped),
  writeFile('cordis.patch.yml', `- insert:
    - id: "agenticui-${application.id}"
      name: ${plugin}
      config: {}
`),
])
console.log(name + ' · ' + application.id + ' · 已生成工作台入口与 DSH 插件')

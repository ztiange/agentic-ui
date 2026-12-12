#!/usr/bin/env node
/**
 * 构建 client 半面：tsc 出 CommonJS，再把**多个模块**打包进 DSH 的模块装载协议。
 *
 * 与 rmb-edl 仓库 app/agent/dsh/scripts/build-client.mjs 同一套做法（示例不另造构建链）：
 * DSH 官方用 tsdown 产出一个自包含 bundle，这里没有 tsdown，就用 tsc + 自己的拼装。
 * tsc 的 commonjs 输出是一个模块一个文件（index.js、session.js…），而
 * `window.__ModuleLoader__.load` 的 factory 只拿到平台模块表的 `require` ——
 * 它不认识相对路径。所以这里把产物按「模块表 + 本地 require」重新拼成一个文件：
 *   - 相对 id（./session）走本地模块表；
 *   - 非相对 id（react、react/jsx-runtime）交回平台 require。
 * client 面禁止 import 其它插件的运行时值（见 dsh-plugin-development §6.3），
 * 所以「本地表 + 平台表」这两档就是全部。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, 'build', 'client')
const output = path.join(root, 'lib', 'client.js')
const pluginId = 'dsh-agenticui-workspace'

execFileSync('node', [path.join(here, 'dsh-types.mjs')], { cwd: root, stdio: 'inherit' })
// 先清掉上一轮产物：删掉/改名的 client 模块不该被当成模块继续打进包里
rmSync(outDir, { recursive: true, force: true })
execFileSync('node', [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.client.json'], {
  cwd: root,
  stdio: 'inherit',
})

/**
 * 收集 tsc 产物：{ 模块 id: 源码 }，id 用相对 outDir 的无扩展名路径。
 * @param {string} dir
 * @returns {Record<string, string>}
 */
function collectModules(dir) {
  /** @type {Record<string, string>} */
  const modules = {}
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      Object.assign(modules, prefixKeys(collectModules(full), `${entry.name}/`))
    } else if (entry.name.endsWith('.js')) {
      modules[entry.name.slice(0, -3)] = readFileSync(full, 'utf8')
    }
  }
  return modules
}

/**
 * 给子目录里的模块 id 统一加前缀。
 * @param {Record<string, string>} modules
 * @param {string} prefix
 * @returns {Record<string, string>}
 */
function prefixKeys(modules, prefix) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const [key, value] of Object.entries(modules)) out[`${prefix}${key}`] = value
  return out
}

const modules = collectModules(outDir)
const entryId = 'index'
if (modules[entryId] === undefined) {
  throw new Error(`找不到入口 ${path.join(outDir, `${entryId}.js`)}`)
}

const table = Object.entries(modules)
  .map(([id, source]) => `\t\t${JSON.stringify(id)}: function (module, exports, require) {\n${source}\t\t},`)
  .join('\n')

const wrapped = `// 由 scripts/build-client.mjs 生成，勿手改；源码在 src/client/。
window.__ModuleLoader__.load({
\tid: ${JSON.stringify(pluginId)},
\tfactory: (require) => {
\t\tvar __modules = {
${table}
\t\t};
\t\tvar __cache = {};
\t\tfunction __require(id) {
\t\t\tvar key = id.replace(/^\\.\\//, "").replace(/\\.js$/, "");
\t\t\tif (!Object.prototype.hasOwnProperty.call(__modules, key)) return require(id);
\t\t\tif (!Object.prototype.hasOwnProperty.call(__cache, key)) {
\t\t\t\tvar module = { exports: {} };
\t\t\t\t__cache[key] = module;
\t\t\t\t__modules[key](module, module.exports, __require);
\t\t\t}
\t\t\treturn __cache[key].exports;
\t\t}
\t\t__require(${JSON.stringify(entryId)});
\t\treturn __cache[${JSON.stringify(entryId)}].exports;
\t}
});
`

mkdirSync(path.dirname(output), { recursive: true })
writeFileSync(output, wrapped)
process.stdout.write(
  `lib/client.js ← ${Object.keys(modules).length} modules, ${wrapped.length} bytes (${Object.keys(modules).sort().join(', ')})\n`,
)

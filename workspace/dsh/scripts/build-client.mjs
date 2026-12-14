/** 与开发页共享插件入口和构建检查。DSH 提供 React，插件只携带组件。 */
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { browserBundle } from '../../build.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
execFileSync('npm', ['run', 'typecheck'], { cwd: root, stdio: 'inherit' })
const code = await browserBundle({
  absWorkingDir: root,
  entryPoints: ['src/client/index.tsx'],
  tsconfig: 'tsconfig.client.json',
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
  format: 'cjs',
  minify: true,
})
const normalized = code.replace(/[ \t]+$/gm, '')
const wrapped = `// 由 scripts/build-client.mjs 生成，勿手改。
window.__ModuleLoader__.load({
  id: "dsh-agenticui-workspace",
  factory: (require) => {
    const module = { exports: {} }
${normalized}
    return module.exports
  }
})
`
await mkdir(new URL('../lib/', import.meta.url), { recursive: true })
await writeFile(new URL('../lib/client.js', import.meta.url), wrapped)
console.log(`lib/client.js · ${Buffer.byteLength(wrapped)} bytes`)

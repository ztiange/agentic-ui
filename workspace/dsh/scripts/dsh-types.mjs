#!/usr/bin/env node
/**
 * 生成 tsconfig.dsh.json：把 @deepseek-ai/* 指向当前 DSH 安装的 node_modules。
 *
 * 为什么需要：DSH 的客户端契约只以运行时安装的 .d.ts 为准（0.2.0-rc.2 并未发布到
 * npm 的默认 tag），所以不能把版本写进 devDependencies，也不能把本机绝对路径提交进仓库。
 * 构建前跑一次，生成的文件与本机相关，已 gitignore。
 *
 * 解析顺序：DSH_MODULES → $DSH_HOME/profiles/node_modules → `dsh` 可执行文件所在包。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

function findModules() {
  const candidates = []
  if (process.env.DSH_MODULES) candidates.push(process.env.DSH_MODULES)
  if (process.env.DSH_HOME) candidates.push(path.join(process.env.DSH_HOME, 'profiles', 'node_modules'))
  candidates.push(path.join(process.env.HOME ?? '', '.dsh', 'profiles', 'node_modules'))
  try {
    const bin = execFileSync('which', ['dsh'], { encoding: 'utf8' }).trim()
    if (bin) {
      // <prefix>/lib/node_modules/@deepseek-ai/dsh/lib/bin.js → 包根 node_modules
      const pkgRoot = path.resolve(realpathSync(bin), '../../..')
      candidates.push(path.join(pkgRoot, 'node_modules'))
    }
  } catch {
    // 没有 dsh 时可执行文件：留给下面的明确报错
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(path.join(candidate, '@deepseek-ai'))) return candidate
  }
  throw new Error(
    '找不到 @deepseek-ai 包目录；设置 DSH_MODULES 或 DSH_HOME 后再试（见 scripts/dsh-types.mjs）',
  )
}

const modules = findModules()
const pkg = path.join(modules, '@deepseek-ai', '*')
const config = {
  compilerOptions: {
    baseUrl: '.',
    // 只用 node10 解析；exports 子路径（/client）在这里没有目录落点，因此直接指向 .d.ts。
    // 更具体的子路径写在前面：TS 按声明顺序取第一个匹配。
    paths: {
      '@deepseek-ai/*/client': [path.join(pkg, 'lib/types/client/index.d.ts')],
      '@deepseek-ai/*': [path.join(pkg, 'lib/types/index.d.ts')],
    },
  },
}
writeFileSync(path.join(root, 'tsconfig.dsh.json'), `${JSON.stringify(config, null, 2)}\n`)
process.stdout.write(`tsconfig.dsh.json → ${modules}\n`)

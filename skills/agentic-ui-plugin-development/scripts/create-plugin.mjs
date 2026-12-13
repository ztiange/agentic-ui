#!/usr/bin/env node
// 在独立工程下创建一个新包。只生成源文件，不安装依赖或更改宿主。
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const skill = fileURLToPath(new URL('../', import.meta.url))

async function sdkArchive(explicit) {
  if (explicit) return resolve(explicit)
  const bundled = join(skill, 'assets/agentic-ui-sdk.tgz')
  if (await stat(bundled).then(s => s.isFile(), () => false)) return bundled
  const repo = process.env.AGENTIC_UI_ROOT || resolve(skill, '../..')
  const json = await readFile(join(repo, 'sdk/package.json'), 'utf8').catch(() => null)
  const manifest = json && JSON.parse(json)
  if (manifest?.name === '@agentic-ui/sdk') {
    return join(repo, 'dist', 'agentic-ui-sdk-' + manifest.version + '.tgz')
  }
  throw new Error('请通过 --sdk 指定已打包的 @agentic-ui/sdk .tgz，或使用包含 SDK 的 Skill 分发包')
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { id: { type: 'string' }, name: { type: 'string' }, sdk: { type: 'string' } },
  })
  const id = values.id
  if (positionals.length !== 1 || !id || !/^[a-z][a-z0-9_]*$/.test(id)) {
    throw new Error('用法：node create-plugin.mjs 新目录 --id orders [--name @org/dsh-orders] [--sdk 文件.tgz]。模板 ID 请使用小写字母开头的英文、数字或下划线')
  }
  const name = values.name ?? 'dsh-' + id.replaceAll('_', '-')
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) {
    throw new Error('无效的 npm 包名')
  }
  const sdk = await sdkArchive(values.sdk)
  if (!sdk.endsWith('.tgz') || !await stat(sdk).then(s => s.isFile(), () => false)) {
    throw new Error('找不到 SDK 压缩包 ' + sdk + '。请在 Agentic UI 根目录运行 npm run pack:sdk，或使用 --sdk 指定文件')
  }
  const target = resolve(positionals[0])
  await mkdir(dirname(target), { recursive: true })
  await mkdir(target) // 已存在的目录交给调用者合并，绝不写入。
  await mkdir(join(target, 'src'))
  await mkdir(join(target, 'vendor'))
  await copyFile(sdk, join(target, 'vendor/agentic-ui-sdk.tgz'), constants.COPYFILE_EXCL)
  const write = (path, data) => writeFile(join(target, path),
    typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })

  await write('package.json', {
    name, version: '0.1.0', type: 'module',
    files: ['lib', 'cordis.patch.yml'],
    exports: {
      '.': './lib/host.js', './application': './lib/application.js', './renderers': './lib/renderers.js',
      './client': './lib/client.js', './cordis.patch.yml': './cordis.patch.yml', './package.json': './package.json',
    },
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', inject: ['dsh-agenticui-workspace'] } },
    scripts: { build: 'tsc --noEmit && agentic-ui-build', prepack: 'npm run build' },
    devDependencies: {
      '@agentic-ui/sdk': 'file:vendor/agentic-ui-sdk.tgz', '@types/react': '19.3.3',
      esbuild: '0.28.1', react: '19.2.7', typescript: '5.7.2',
    },
  })
  await write('tsconfig.json', {
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', jsx: 'react-jsx', strict: true,
      allowImportingTsExtensions: true, noEmit: true,
    },
    include: ['src'],
  })
  await write('.gitignore', 'node_modules/\n/lib/\n/cordis.patch.yml\n/*.tgz\n')
  await write('src/schema.ts', `import { object, string } from '@agentic-ui/sdk/schema'

export const lookup = object({ recordId: string().required() })
export const detail = object({ recordId: string().required(), title: string().required() })
`)
  await write('src/application.ts', `import { defineApplication, defineCapability, defineTool, type Resolver } from '@agentic-ui/sdk'
import type { Infer } from '@agentic-ui/sdk/schema'
import { detail, lookup } from './schema.ts'

export default function createApplication() {
  const resolver: Resolver<Infer<typeof lookup>, Infer<typeof detail>> = {
    input: lookup, output: detail,
    resolve: ({ recordId }) => ({ data: { recordId, title: '示例记录' } }),
  }
  const toAgent = ({ recordId, title }: Infer<typeof detail>) => ({ recordId, title })
  const query = defineTool({ id: '${id}_query', description: '按编号查询记录，仅返回文字', resolver, toAgent })
  const open = defineTool({
    id: '${id}_open', description: '按编号打开记录详情', resolver, toAgent,
    surface: {
      kind: 'view', id: '${id}.detail', title: '记录详情',
      rendererId: '${id}.card', dataSchema: detail,
    },
  })
  return defineApplication({
    id: '${id}', name: '${id}',
    capabilities: [defineCapability({ id: '${id}_records', tools: [query, open] })],
  })
}
`)
  await write('src/renderers.tsx', `import { defineRenderer } from '@agentic-ui/sdk/client'
import { detail } from './schema.ts'

const card = defineRenderer({
  id: '${id}.card', schema: detail,
  examples: [{
    surfaceId: '${id}.detail', queryTool: '${id}_query',
    say: '查看记录 R-1001', args: { recordId: 'R-1001' },
  }],
  component: ({ data }) => <article><h3>{data.title}</h3><p>编号 {data.recordId}</p></article>,
})

export default { ${id}_records: [card] }
`)
  console.log('已创建 ' + name + ' · ' + target)
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })

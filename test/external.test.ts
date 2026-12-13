import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { generateRegistry } from '../workspace/build.ts'
import { loadApplications } from '../workspace/catalog.ts'
import { createRendererRegistry } from '../workspace/dsh/src/client/registry.ts'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))

test('独立应用编译后可由清单及 DSH 两端加载，无需修改内置能力', async t => {
  // 临时 SDK 使用本次源码和根工程的开发依赖，不依赖已安装的示例或 dist。
  const dir = await mkdtemp(join(root, '.app-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const sdk = join(dir, 'node_modules/@agentic-ui/sdk')
  await mkdir(sdk, { recursive: true })
  for (const file of ['package.json', 'build.mjs']) await cp(join(root, 'sdk', file), join(sdk, file))
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', join(root, 'sdk/tsconfig.json'),
    '--outDir', join(sdk, 'lib')])
  const app = join(dir, 'author')
  await mkdir(app)
  for (const file of ['src', 'package.json', 'tsconfig.json']) {
    await cp(join(root, 'examples/dsh-tickets', file), join(app, file), { recursive: true })
  }
  const build = () => execFileSync(process.execPath, [join(sdk, 'build.mjs')], { cwd: app, stdio: 'pipe' })
  build()
  const pkg = 'dsh-ticket-followup'
  assert.match(await readFile(join(app, 'cordis.patch.yml'), 'utf8'), /name: "dsh-ticket-followup"/)
  const workspace = pathToFileURL(join(dir, 'workspace') + '/')
  await mkdir(workspace)
  await symlink(app, join(dir, 'node_modules', pkg), 'dir')
  const manifest = new URL('enabled.json', workspace)
  await writeFile(manifest, JSON.stringify([{ package: pkg }]))
  const { applications, groups } = await generateRegistry(workspace)
  assert.equal(applications[0].id, 'aftercare')
  assert.equal(applications[0].capabilities[0].tools[0].id, 'followup_open')
  assert.equal(groups.followup[0].id, 'followup.editor')

  const installed = createRequire(new URL('package.json', workspace))
  const host = await import(pathToFileURL(installed.resolve(pkg)).href)
  assert.deepEqual(host.inject, ['agenticUI'])
  let registered = ''
  host.apply({
    effect: (install: Function) => install(),
    agenticUI: { registerApplication: ({ id }: { id: string }) => { registered = id } },
  })
  assert.equal(registered, 'aftercare')
  const script = await readFile(installed.resolve(pkg + '/client'), 'utf8')
  assert.doesNotMatch(script, /followup_open|src\/application\.ts/)
  const registry = createRendererRegistry([])
  let updates = 0
  const unsubscribe = registry.subscribe(() => { updates++ })
  let dispose!: () => void
  const load = ({ id, factory }: { id: string, factory: Function }) => {
    assert.equal(id, pkg)
    const plugin = factory(require)
    assert.deepEqual([...plugin.inject], ['agenticUI'])
    plugin.apply({
      effect: (install: Function) => { dispose = install() },
      agenticUI: { registerRenderers: registry.registerRenderers },
    })
  }
  runInNewContext(script, { window: { __ModuleLoader__: { load } } })
  assert.equal(registry.snapshot()[0].id, 'followup.editor')
  assert.throws(() => registry.registerRenderers('other', groups.followup), /重复注册视图/)
  dispose()
  dispose()
  unsubscribe()
  assert.equal(updates, 2)
  assert.equal(registry.snapshot().length, 0)

  await writeFile(manifest, JSON.stringify([{ package: pkg }, { package: pkg }]))
  await assert.rejects(generateRegistry(workspace), /重复应用/)
  await writeFile(manifest, '[{"package":"../author"}]')
  await assert.rejects(loadApplications(workspace), /npm 包名/)
  await writeFile(join(app, 'src/renderers.tsx'), 'export default { followup: [] }')
  assert.throws(build, /缺少视图 followup.editor/)
})

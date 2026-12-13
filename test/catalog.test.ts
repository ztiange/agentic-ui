import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { browserBundle, generateRegistry } from '../workspace/build.ts'
import { loadApplications } from '../workspace/catalog.ts'
import { createRuntime } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'

// 独立目录中只放 enabled.json 和一个能力，不修改真实清单或生成物。
async function fixture(t: import('node:test').TestContext) {
  const scratch = await mkdtemp(fileURLToPath(new URL('../.catalog-test-', import.meta.url)))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const root = pathToFileURL(scratch + '/')
  const workspace = new URL('workspace/', root)
  const dir = new URL('capabilities/sample/', root)
  await mkdir(workspace)
  await mkdir(dir, { recursive: true })
  const manifest = new URL('enabled.json', workspace)
  const client = new URL('client.tsx', dir)
  const sdk = fileURLToPath(new URL('../src/', import.meta.url))
  await writeFile(manifest, '[{"id":"demo","name":"Demo","capabilities":["sample"]}]')
  await writeFile(new URL('schema.ts', dir), `
    import { object, string } from '${sdk}schema.ts'
    export const output = object({ text: string().required() })
  `)
  await writeFile(new URL('capability.ts', dir), `
    import { defineCapability, object } from '${sdk}index.ts'
    import { output } from './schema.ts'
    export default defineCapability({
      id: 'sample',
      tools: [{
        id: 'demo_ui_sample_show', description: '打开样例',
        surface: { kind: 'view', id: 'sample.show', title: '样例', rendererId: 'sample.card', dataSchema: output },
        resolver: { input: object({}), output, resolve: () => ({ data: { text: 'ok' } }) },
        toAgent: () => ({}),
      }],
    })
  `)
  const source = `
    import { defineRenderer, object, string } from '${sdk}client.ts'
    import { output } from './schema.ts'
    export default defineRenderer({
      id: 'sample.card', schema: output, component: ({ data }) => <b>{data.text}</b>,
    })
  `
  await writeFile(client, source)
  return { workspace, manifest, client, source, dir }
}

test('同一应用的能力共享服务，其他应用使用自己的服务', async t => {
  const { workspace, manifest } = await fixture(t)
  for (const id of ['first', 'second', 'third']) {
    const dir = new URL('../capabilities/' + id + '/', workspace)
    await mkdir(dir)
    await writeFile(new URL('capability.ts', dir),
      `export default services => ({ id: '${id}', tools: [], services })`)
  }
  await writeFile(manifest, JSON.stringify([
    { id: 'one', name: 'One', capabilities: ['first', 'second'] },
    { id: 'two', name: 'Two', capabilities: ['third'] },
  ]))
  const create = await loadApplications(workspace)
  const apps = create(id => ({ root: id }))
  const [first, second, third] = apps.flatMap(app => app.capabilities)
    .map(item => Reflect.get(item, 'services'))
  assert.equal(first, second)
  assert.deepEqual(first, { root: 'one' })
  assert.deepEqual(third, { root: 'two' })
})

test('只加能力目录和启用 ID 即可调用并渲染，删除入口后构建点名缺失的视图', async t => {
  const { workspace, client, dir } = await fixture(t)
  const { applications, groups } = await generateRegistry(workspace)
  const host = createTestHostPort()
  const ui = createRuntime({ host, applications, namespace: 'demo', identity: async () => ({ accountId: 'alice' }) })
  t.after(ui.mount())
  const sessionId = await host.session.create({ title: '测试', workspace: '' })
  await host.callTool('demo_ui_sample_show', {}, sessionId)
  const data = (await ui.workspaceFor({ sessionId }).current())!
  const [renderer] = groups.sample
  assert.equal(renderer.id, data.target.view)
  const element = renderer.render({ ...data, sessionId })
  assert.deepEqual((element.props as { data: unknown }).data, { text: 'ok' })
  const registry = await readFile(new URL('build/registry.ts', workspace), 'utf8')
  assert.match(registry, /sample\/client\.tsx/)
  assert.doesNotMatch(registry, /capability\.ts|hello-world|quotes|files/)
  await rename(client, new URL('removed.tsx', dir))
  await assert.rejects(generateRegistry(workspace), /sample.*缺少视图 sample.card.*client/)
})

test('构建拒绝输出契约不一致、视图重名和服务端依赖', async t => {
  const { workspace, source, client, dir, manifest } = await fixture(t)
  await writeFile(client, source.replace('schema: output', `schema: output,
    examples: [{ surfaceId: 'sample.show', say: '测试', args: {}, queryTool: 'wrong_query' }]`))
  await assert.rejects(generateRegistry(workspace), /示例查询工具与 sample.show 不符/)
  await writeFile(client, source.replace('schema: output', 'schema: object({ wrong: string() })'))
  await assert.rejects(generateRegistry(workspace), /sample.card.*输出契约不一致/)
  await writeFile(client, source.replace('export default', 'const renderer =') + '\nexport default [renderer, renderer]')
  await assert.rejects(generateRegistry(workspace), /重复注册视图 sample.card/)
  await writeFile(new URL('service.ts', dir), "export const serverValue = 'SERVER_ONLY_VALUE'")
  await writeFile(client, "import { serverValue } from './service.ts'\n" + source.replace('data.text', 'serverValue'))
  await assert.rejects(generateRegistry(workspace), /禁止引入服务端模块.*service.ts/)
  await writeFile(manifest, '[{"id":"demo","name":"Demo","capabilities":["sample","sample"]}]')
  await assert.rejects(generateRegistry(workspace), /重复/)
})

test('浏览器构建禁止直接引入会话串行调度器', async () => {
  await assert.rejects(browserBundle({
    entryPoints: [fileURLToPath(new URL('../src/runtime/serial.ts', import.meta.url))],
  }), /禁止引入服务端模块.*runtime.*serial/)
})

test('五个内置能力均可独立启用，服务端工具与浏览器注册表只包含所选能力', async t => {
  for (const [id, view, names] of [
    ['hello-world', 'hello', ['greet_ui_hello_world', 'greet_ui_hello_person']],
    ['weather', 'weather.forecast', ['weather_query', 'greet_ui_weather_forecast']],
    ['quotes', 'quotes', ['greet_ui_market_quotes']],
    ['tickets', 'ticket', ['ticket_open']],
    ['files', 'files', ['greet_ui_files_browse']],
  ] as const) {
    const { workspace, manifest } = await fixture(t)
    await symlink(new URL('../capabilities/' + id, import.meta.url), new URL('../capabilities/' + id, workspace), 'dir')
    await writeFile(manifest, JSON.stringify([{ id: 'demo', name: 'Demo', capabilities: [id] }]))
    const { applications, groups } = await generateRegistry(workspace)
    const ui = createRuntime({
      namespace: 'greet', identity: async () => ({ accountId: 'demo' }), applications, host: createTestHostPort(),
    })
    t.after(ui.mount())
    assert.deepEqual(ui.toolSpecs().map(tool => tool.name), names)
    assert.deepEqual(Object.keys(groups), [id])
    assert.deepEqual(groups[id].map(renderer => renderer.id), [view])
  }
})

test('静态宿主只发布页面资源，不直接发布服务端能力和 DSH 入口', async () => {
  const { serveExamples } = await import('../workspace/static.ts')
  async function status(path: string) {
    let result = 0
    await serveExamples({ url: '/examples/' + path } as import('node:http').IncomingMessage, {
      writeHead(code: number) { result = code }, end() {},
    } as import('node:http').ServerResponse)
    return result
  }
  assert.equal(await status('workspace/ui/index.html'), 200)
  assert.equal(await status('workspace/render/views.mjs'), 200)
  assert.equal(await status('capabilities/files/service.ts'), 404)
  assert.equal(await status('workspace/dsh/index.js'), 404)
})

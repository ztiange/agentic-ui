import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { defineApplication, type Application, type Capability } from '../src/application.ts'
import type { createMockTickets } from './mock-tickets.ts'
import type { DemoDomainOptions } from './compose.ts'

type Dependencies = Pick<DemoDomainOptions, 'loadQuotes' | 'now'> & {
  root: string
  tickets?: ReturnType<typeof createMockTickets>['tickets']
}

/** 只加载显式启用的内置能力或已安装的应用包。清单顺序也是工具和视图的顺序。 */
export async function loadApplications(workspace: URL) {
  const manifest: unknown = JSON.parse(await readFile(new URL('enabled.json', workspace), 'utf8'))
  if (!Array.isArray(manifest) || !manifest.length) throw new Error('enabled.json 需要非空应用列表')
  const packages = new WeakMap<Application, string>()
  const require = createRequire(new URL('package.json', workspace))
  const factories = await Promise.all(manifest.map(async app => {
    if (app && Object.hasOwn(app, 'package')) {
      const name = app.package
      if (Object.keys(app).length !== 1 || typeof name !== 'string' ||
          !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) {
        throw new Error('外部应用需要单独指定有效的 npm 包名')
      }
      const entry = require.resolve(name + '/application')
      require.resolve(name + '/renderers')
      const { default: create } = await import(pathToFileURL(entry).href)
      if (typeof create !== 'function') throw new Error(name + '/application 缺少默认工厂')
      return () => {
        const application: Application = create()
        if (!application?.id) throw new Error(name + ' 未同步返回应用')
        packages.set(application, name)
        return application
      }
    }
    if (!Array.isArray(app?.capabilities)) throw new Error('应用缺少能力列表')
    const create = await loadCapabilities(workspace, app.capabilities)
    const { id, name, description, skills } = app
    return (services: (id: string) => Dependencies) => defineApplication({
      id, name, description, skills, capabilities: create(services(id)),
    })
  }))
  const createApplications = (services: (applicationId: string) => Dependencies) =>
    factories.map(create => create(services))
  return Object.assign(createApplications, { packages })
}

async function loadCapabilities(workspace: URL, ids: unknown[]) {
  const seen = new Set<string>()
  const factories: Array<(deps: Dependencies) => Capability> = []
  for (const id of ids) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/.test(id) || seen.has(id)) {
      throw new Error(`能力 ID 不合法或重复：${id}`)
    }
    seen.add(id)
    const entry = new URL(`../capabilities/${id}/capability.ts`, workspace)
    const { default: factory } = await import(entry.href)
    factories.push(deps => {
      const capability: Capability = typeof factory === 'function' ? factory(deps) : factory
      if (capability?.id !== id) throw new Error(`能力目录 ${id} 与导出 ID ${capability?.id} 不一致`)
      return capability
    })
  }
  return (deps: Dependencies) => factories.map(create => create(deps))
}

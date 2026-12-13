import { readFile } from 'node:fs/promises'
import type { SurfacePlugin } from '../src/plugin.ts'
import type { DemoDomainOptions } from './compose.ts'

type Dependencies = Pick<DemoDomainOptions, 'loadQuotes' | 'now'> & { root: string }

/** 只解析仓库内显式启用的插件。清单顺序也是工具和视图的顺序。 */
export async function loadPlugins(workspace: URL) {
  const ids: unknown = JSON.parse(await readFile(new URL('enabled.json', workspace), 'utf8'))
  if (!Array.isArray(ids) || !ids.length) throw new Error('enabled.json 需要非空插件 ID 列表')
  const seen = new Set<string>()
  const factories: Array<(deps: Dependencies) => SurfacePlugin> = []
  for (const id of ids) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/.test(id) || seen.has(id)) {
      throw new Error(`插件 ID 不合法或重复：${id}`)
    }
    seen.add(id)
    const entry = new URL(`../plugins/${id}/plugin.ts`, workspace)
    const { default: factory } = await import(entry.href)
    factories.push(deps => {
      const plugin: SurfacePlugin = typeof factory === 'function' ? factory(deps) : factory
      if (plugin?.id !== id) throw new Error(`插件目录 ${id} 与导出 ID ${plugin?.id} 不一致`)
      return plugin
    })
  }
  return (deps: Dependencies) => factories.map(create => create(deps))
}

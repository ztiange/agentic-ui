/** 工单仍由领域提供任务、跨字段校验和提交逻辑。插件只认领页面、导航和只读查询。 */
import { defineSurfacePlugin, type SurfacePluginsOptions } from '../../../src/index.ts'
import type { DomainAdapter } from '../../../src/ports.ts'
import { SURFACES } from './registry.ts'

export function ticketPlugins(adapter: DomainAdapter): SurfacePluginsOptions {
  const { resolveTarget, readTools, ...workflow } = adapter
  const tickets = defineSurfacePlugin({ id: 'tickets', surfaces: SURFACES, resolveTarget, readTools })
  return { ...workflow, plugins: [tickets] }
}

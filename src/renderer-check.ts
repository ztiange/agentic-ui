import { isDeepStrictEqual } from 'node:util'
import { isOpenUIConversation, rendererOf, type Application } from './application.ts'
import type { AnswerRenderer, Renderer } from './client.ts'
import { collectApplications } from './runtime/catalog.ts'

/** 打包应用和装配工作台时使用相同的两端契约。 */
export function validateRenderers(applications: readonly Application[], groups: Record<string, Renderer[]>,
  catalog = collectApplications(applications), answerGroups: Record<string, AnswerRenderer[]> = {}) {
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) {
    throw new Error('视图入口需要按能力 ID 分组')
  }
  for (const [id, group] of Object.entries(groups)) {
    if (!catalog.renderers.has(id) || !Array.isArray(group)) throw new Error('无效的视图分组 ' + id)
  }
  const capabilities = applications.flatMap(app => app.capabilities)
  for (const capability of capabilities) {
    const expected = new Set(capability.tools.filter(tool => tool.answer || isOpenUIConversation(tool.surface)).map(tool => tool.id))
    const answers = answerGroups[capability.id] ?? []
    if (!Array.isArray(answers)) throw new Error('回答视图需要数组')
    for (const renderer of answers) {
      if (!expected.delete(renderer?.tool)) throw new Error(`能力 ${capability.id} 未声明或重复的回答视图 ${renderer?.tool}`)
      if (typeof renderer.programOf !== 'function' || typeof renderer.mount !== 'function') {
        throw new Error('无效的回答视图 ' + renderer.tool)
      }
    }
    if (expected.size) throw new Error('缺少回答视图 ' + [...expected].join(', '))
    const declared = catalog.renderers.get(capability.id)!
    const clients = Object.hasOwn(groups, capability.id) ? groups[capability.id] : []
    const matched = new Set<string>()
    for (const renderer of clients) {
      const view = renderer.id
      if (matched.has(view)) throw new Error(`能力 ${capability.id} 重复注册视图 ${view}`)
      const output = declared.get(view)
      if (!output) throw new Error(`能力 ${capability.id} 未声明视图 ${view}`)
      if (typeof renderer.render !== 'function' || !isDeepStrictEqual(output.fields, renderer.schema?.fields)) {
        throw new Error(`能力 ${capability.id} 的视图 ${view} 输出契约不一致`)
      }
      for (const example of renderer.examples) {
        const tool = capability.tools.find(item => {
          if (item.surface?.id !== example.surfaceId) return false
          const declaration = rendererOf(item.surface)
          return declaration.type === 'custom' && declaration.id === view
        })
        if (!tool) throw new Error(`能力 ${capability.id} 的示例引用了未声明的面 ${example.surfaceId}`)
        if (example.queryTool && !capability.tools.some(t => !t.surface && t.id === example.queryTool && t.resolver === tool.resolver)) throw new Error(`示例查询工具与 ${example.surfaceId} 不符`)
        tool.resolver.input.parse(example.args)
      }
      matched.add(view)
    }
    for (const [view, schema] of declared) {
      if (schema && !matched.has(view)) throw new Error(`能力 ${capability.id} 缺少视图 ${view}`)
    }
  }
}

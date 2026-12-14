/** 可选的 OpenUI 适配器。只有引用它的能力才会把 lang-core 带入浏览器。 */
import { createParser, isElementNode, resolveStateField, type ElementNode, type ParseResult } from '@openuidev/lang-core'
import { createRendererRuntime, type RendererOptions, type RendererTree, type RendererView } from '@openuidev/lang-core/runtime'
import type { AnswerContext } from '../client.ts'

export function findElement(node: unknown, type: string): ElementNode | undefined {
  if (isElementNode(node)) {
    if (node.typeName === type) return node
    return findElement(Object.values(node.props), type)
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findElement(child, type)
      if (match) return match
    }
  }
}

export function stateField(view: RendererView, element: ElementNode, name: string) {
  return resolveStateField(name, element.props[name], view.store, view.evaluationContext,
    field => view.getFieldValue(undefined, field),
    (field, value) => view.setFieldValue(undefined, element.typeName, field, value))
}

export interface QueryFrame {
  tree: RendererTree
  view: RendererView
  /** 服务端实际返回的数据，供行操作等需要可信数据的组件使用。 */
  result: unknown
}

export function defineOpenUIQuery(options: {
  library: RendererOptions['library']
  tool: string
  accepts?: (parsed: ParseResult, args?: Record<string, unknown>) => boolean
}) {
  const { library, tool, accepts } = options
  function parse(program: string, args?: Record<string, unknown>) {
    if (!program.trim() || program.length > 8000) return
    const parsed = createParser(library.toJSONSchema()).parse(program)
    const { root, meta, mutationStatements, queryStatements } = parsed
    const [query] = queryStatements
    if (!root || root.typeName !== library.root || meta.incomplete || meta.unresolved.length || meta.errors.length ||
        mutationStatements.length || queryStatements.length !== 1 || !query.complete || query.refreshAST || query.defaultsAST ||
        query.toolAST?.k !== 'Str' || query.toolAST.v !== tool || (accepts && !accepts(parsed, args))) return
    return query.statementId
  }

  function programOf(argsRaw: string) {
    try {
      const args = JSON.parse(argsRaw)
      const program: unknown = args?.card
      return typeof program === 'string' && parse(program, args) ? program : null
    } catch {
      return null
    }
  }

  function mount(program: string, callTool: AnswerContext['callTool'], draw: (frame: QueryFrame) => void) {
    const id = parse(program)
    if (!id) throw new Error('无效的查询卡片')
    // 每次挂载单独创建状态与查询缓存。模型的 Query 只能访问当前能力声明的这个读工具。
    const provider = {
      [tool]: async (args: Record<string, unknown>) => {
        const result = await callTool(tool, args)
        if (result.status !== 'ok') throw new Error(result.message ?? '查询失败')
        return result.data
      },
    }
    const runtime = createRendererRuntime({ library, toolProvider: () => provider })
    let disposed = false
    const redraw = () => {
      if (disposed) return
      const { view, tree } = runtime.render(program, false)
      runtime.commit()
      draw({ view, tree, result: view.queryManager.getResult(id) })
    }
    runtime.mount()
    const unsubscribe = runtime.subscribe(redraw)
    function dispose() {
      disposed = true
      unsubscribe()
      runtime.unmount()
    }
    try { redraw() } catch (error) { dispose(); throw error }
    return dispose
  }

  return { tool, programOf, mount }
}

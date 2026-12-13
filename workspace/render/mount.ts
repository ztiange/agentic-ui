/** 静态壳在原有 DOM 注册表中挂载 React。同步提交后才允许回报 applied。 */
import type { ViewContext } from '../../src/client.ts'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { legacy, renderers } from '../build/registry.ts'
import { legacyViews, legacyExamples } from '../views.mjs'

export const DEMO_UTTERANCES = [...renderers.flatMap(renderer => renderer.examples), ...legacyExamples]

export const VIEWS = [
  ...legacyViews.filter(view => legacy.includes(view.name)),
  ...renderers.map(renderer => ({
    name: renderer.id,
    render(event: Parameters<typeof renderer.render>[0], context: ViewContext) {
      const element = renderer.render(event, context)
      const node = document.createElement('div')
      let failed = false
      const root = createRoot(node, { onUncaughtError: () => { failed = true } })
      try {
        flushSync(() => root.render(element))
        if (failed || !node.hasChildNodes()) throw new Error(`无法挂载 ${renderer.id}`)
        return {
          node, dispose: () => root.unmount(),
          update: (next: ViewContext) => root.render(renderer.render(event, next)),
        }
      } catch (error) {
        root.unmount()
        throw error
      }
    },
  })),
]

/** 静态壳在原有 DOM 注册表中挂载 React。同步提交后才允许回报 applied。 */
import type { ViewContext } from '../../src/client.ts'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { renderers } from '../build/registry.ts'

export { answers } from '../build/registry.ts'

export const DEMO_UTTERANCES = [...renderers.flatMap(renderer => renderer.examples)]

export const VIEWS = [
  ...renderers.map(renderer => ({
    name: renderer.id,
    render(event: Parameters<typeof renderer.render>[0], context: ViewContext) {
      const element = renderer.render(event, context)
      const node = document.createElement('div')
      let failed = false
      let currentEvent = event
      const root = createRoot(node, { onUncaughtError: () => { failed = true } })
      try {
        flushSync(() => root.render(element))
        if (failed || !node.hasChildNodes()) throw new Error(`无法挂载 ${renderer.id}`)
        return {
          node, dispose: () => root.unmount(),
          update: (next: ViewContext, nextEvent?: Parameters<typeof renderer.render>[0]) => {
            if (nextEvent !== undefined) currentEvent = nextEvent
            root.render(renderer.render(currentEvent, next))
          },
        }
      } catch (error) {
        root.unmount()
        throw error
      }
    },
  })),
]

export { workspaceConnection } from './workspace.ts'

export { PROTOCOL_VERSION } from '../../src/protocol.ts'

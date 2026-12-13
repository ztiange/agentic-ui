/** 浏览器入口。只依赖 React 与可在两端运行的契约。 */
import { createElement, type ComponentType, type ReactElement } from 'react'
import type { Schema } from './schema.ts'
export { string, strings, integer, decimal, nullable, oneOf, boolean, object, rows, type Infer } from './schema.ts'

export interface ViewContext {
  surfaceSpec?: { selection?: { noun?: string, max?: number } | null } | null
  selected?: { id: string, label: string }[]
  saveSelection?: (items: { id: string, label: string }[]) => Promise<void>
}

export interface RendererProps<T> extends ViewContext {
  data: T
  sessionId: string
  surface: string
}

export interface DemoExample {
  surfaceId: string
  queryTool?: string
  say: string
  args: Record<string, unknown>
}

export interface Renderer {
  examples: DemoExample[]
  id: string
  schema: Schema
  render(event: { target: { params?: unknown }, sessionId: string, surface: string }, context?: ViewContext): ReactElement
}

export function defineRenderer<T extends Record<string, unknown>>(options: {
  id: string
  schema: Schema<T>
  examples?: DemoExample[]
  component: ComponentType<RendererProps<NoInfer<T>>>
}): Renderer {
  if (!options.id.trim() || !options.component) throw new TypeError('视图需要 ID 和组件')
  return {
    id: options.id,
    examples: options.examples ?? [],
    schema: options.schema,
    render({ target, surface, sessionId }, context) {
      const data = options.schema.parse(target.params)
      return createElement(options.component, { data, surface, sessionId, surfaceSpec: context?.surfaceSpec, selected: context?.selected, saveSelection: context?.saveSelection })
    },
  }
}

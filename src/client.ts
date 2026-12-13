/** 浏览器入口。只依赖 React 与可在两端运行的契约。 */
import { createElement, type ComponentType, type ReactElement } from 'react'
import { PROTOCOL_VERSION } from './protocol.ts'
import type { Schema } from './schema.ts'
export { string, strings, integer, decimal, nullable, oneOf, boolean, object, rows, type Infer } from './schema.ts'

export type FormState = {
  canDiscard: boolean
  generation: number
  draftVersion: number
  draft: Record<string, unknown>
  proposal?: { proposalId: string, payload: Record<string, unknown> }
  writable: string[]
  actions: Array<{ actionId: string, label: string, writable: readonly string[], requiresConfirmation?: boolean }>
}

export interface ViewContext {
  surfaceSpec?: { selection?: { noun?: string, max?: number } | null } | null
  selected?: { id: string, label: string }[]
  saveSelection?: (items: { id: string, label: string }[]) => Promise<void>
}

export async function workspaceRequest(path: string, sessionId: string, body?: Record<string, unknown>) {
  const response = await fetch(path + (body ? '' : '?sessionId=' + encodeURIComponent(sessionId)), {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-agentic-protocol': String(PROTOCOL_VERSION) },
    body: body ? JSON.stringify({ ...body, sessionId }) : undefined,
  })
  const data = await response.json()
  if (!response.ok || !data.ok) throw new Error(data.message || '工作区请求失败')
  return data
}

export function formActions(sessionId: string, form: FormState) {
  const stamp = { generation: form.generation, draftVersion: form.draftVersion }
  return {
    edit: (fields: Record<string, unknown>) => workspaceRequest('/agentic/edit', sessionId, { ...stamp, fields }),
    submit: (actionId: string, fields: Record<string, unknown>) =>
      workspaceRequest('/agentic/submit', sessionId, { ...stamp, fields, actionId, submissionId: crypto.randomUUID() }),
    settle: (outcome: 'accepted' | 'dismissed') =>
      workspaceRequest('/agentic/proposals/settle', sessionId, { proposalId: form.proposal?.proposalId, outcome }),
    confirm: (confirmationId: string) => workspaceRequest('/agentic/confirm', sessionId, { confirmationId }),
    discard: () => workspaceRequest('/agentic/discard', sessionId, stamp),
  }
}

export interface RendererProps<T> extends ViewContext {
  form?: FormState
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
  render(event: { target: { params?: unknown }, form?: FormState, sessionId: string, surface: string }, context?: ViewContext): ReactElement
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
    render({ target, surface, sessionId, form }, context) {
      const data = options.schema.parse(target.params)
      return createElement(options.component, { data, form, surface, sessionId, surfaceSpec: context?.surfaceSpec, selected: context?.selected, saveSelection: context?.saveSelection })
    },
  }
}

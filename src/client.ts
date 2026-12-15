/** 浏览器入口。只依赖 React 与可在两端运行的契约。 */
import { createElement, Fragment, type ComponentType, type ReactElement } from 'react'
import { PROTOCOL_VERSION } from './protocol.ts'
import type { Schema } from './schema.ts'
import type { FormState, FormMountContext } from './form/types.ts'
import { FormProposalPanel } from './client/form-editing.ts'
export { string, strings, integer, decimal, nullable, oneOf, boolean, object, rows, type Infer } from './schema.ts'
export type {
  AgenticFormAdapter, ApplyRequest, ApplyResult, ExpectedValue, FormChanges, FormDescriptor,
  FormEditingState, FormEvent, FormMountContext, FormProposalView, FormRegistration, FormState,
  JSONObject, JSONValue, PatchOp, Path, ProposalItem, ProposalResult, ValidationResult,
} from './form/types.ts'
export { FORM_EDITING_VERSION, FORM_TOOLS } from './form/types.ts'
export {
  createApplyRequestIds, createFormSessionClient, formRequest,
  type ApplyRequestIds, type FormCaptureResult, type FormSessionClient,
} from './form/browser.ts'

export interface ViewContext {
  surfaceSpec?: { selection?: { noun?: string, max?: number } | null } | null
  selected?: { id: string, label: string }[]
  saveSelection?: (items: { id: string, label: string }[]) => Promise<void>
  formMount?: FormMountContext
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
  const Component = options.component
  function RendererShell(props: RendererProps<NoInfer<T>>) {
    return createElement(Fragment, null,
      createElement(Component, props),
      props.formMount && props.form?.editing?.supported
        ? createElement(FormProposalPanel, {
            sessionId: props.sessionId, form: props.form, formMount: props.formMount,
          })
        : null,
    )
  }
  return {
    id: options.id,
    examples: options.examples ?? [],
    schema: options.schema,
    render({ target, surface, sessionId, form }, context) {
      const data = options.schema.parse(target.params)
      return createElement(RendererShell, {
        data, form, surface, sessionId,
        surfaceSpec: context?.surfaceSpec, selected: context?.selected,
        saveSelection: context?.saveSelection, formMount: context?.formMount,
      })
    },
  }
}

/** 回答视图使用宿主提供的会话工具通道。 */
export interface AnswerToolResult {
  status: string
  data?: unknown
  message?: string
}
export interface AnswerContext {
  sessionId: string
  tools: readonly string[]
  callTool(name: string, args: Record<string, unknown>): Promise<AnswerToolResult>
  /** 首屏只读取同一轮 Tool 调用保存的展示快照，不再次执行 Resolver。 */
  openUI?: (input: {
    tool: string
    args: Record<string, unknown>
    toolArgs: Record<string, unknown>
    callId: string
  }) =>
    Promise<{ snapshotId: string, surface: string, data: unknown }>
  /** 用户改变已声明筛选后，由 Runtime 重查同一个 Tool。 */
  queryUI?: (input: { callId: string, args: Record<string, unknown> }) =>
    Promise<{ snapshotId: string, surface: string, data: unknown }>
  /** 行入口只提交服务端保留的行标识，不能指定目标工具或业务参数。 */
  openRow?: (input: { callId: string, link: string, rowId: unknown }) => Promise<AnswerToolResult>
  /** 回答扩展打开了工作区界面，宿主可借此刷新左栏。 */
  opened(): void
}
export interface AnswerInvocation {
  /** 同轮 Tool 调用的稳定身份，用于关联首屏快照和历史回放。 */
  callId: string
  /** 去掉 card 后的实际业务入参。 */
  args: Record<string, unknown>
}
export interface AnswerRenderer {
  tool: string
  demo?: { title: string, question: string, program: string, args?: Record<string, unknown> }
  /** 工具入参里的程序合法时返回程序，否则 null（沿用原生回答）。 */
  programOf(argsRaw: string): string | null
  /** 把程序挂进容器，返回卸载函数。 */
  mount(container: HTMLElement, program: string, context: AnswerContext, invocation: AnswerInvocation): () => void
}
export function defineAnswerRenderer(spec: AnswerRenderer): AnswerRenderer {
  if (!spec.tool?.trim() || typeof spec.programOf !== 'function' || typeof spec.mount !== 'function') {
    throw new TypeError('回答视图需要工具名、程序校验和挂载函数')
  }
  return spec
}

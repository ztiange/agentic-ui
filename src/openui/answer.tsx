import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Renderer, type Library } from '@openuidev/react-lang'
import { openuiLibrary } from '@openuidev/react-ui/genui-lib'
import componentStyles from '@openuidev/react-ui/layered/styles/index.css'
import { defineAnswerRenderer, type AnswerContext, type AnswerInvocation } from '../client.ts'
import { programFromArgs, type OpenUIFilters } from './program.ts'

export interface OpenUIAnswerOptions {
  tool: string
  surface: string
  demo?: { title: string, question: string, program: string, args?: Record<string, unknown> }
  rowLinks?: readonly { id: string, targetTool: string }[]
  filters?: OpenUIFilters
}

type Snapshot = { snapshotId: string, surface: string, data: unknown }
let styleUsers = 0
let styleElement: HTMLStyleElement | undefined

function retainStyles() {
  if (typeof document === 'undefined') return () => {}
  if (!styleElement) {
    styleElement = document.createElement('style')
    styleElement.dataset.agenticOpenUI = ''
    styleElement.textContent = componentStyles
    document.head.append(styleElement)
  }
  styleUsers++
  let active = true
  return () => {
    if (!active) return
    active = false
    styleUsers--
    if (styleUsers === 0) {
      styleElement?.remove()
      styleElement = undefined
    }
  }
}

function rowAction(action: unknown) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return
  const value = action as { type?: unknown, params?: unknown }
  return value.type === 'agentic_row' && value.params && typeof value.params === 'object' &&
    !Array.isArray(value.params) ? value.params as Record<string, unknown> : undefined
}

/**
 * 会话卡片只渲染已注册的结果行入口。没有目标工具权限时不留下可点击按钮，
 * 也拒绝把 Button 当作通用动作或写入入口。
 */
function rowAwareLibrary(available: readonly { id: string, targetTool: string }[]): Library {
  const button = openuiLibrary.components.Button
  const component = (({ props, ...rest }: Parameters<typeof button.component>[0]) => {
    const params = rowAction((props as Record<string, unknown>).action)
    if (!params) return null
    const requested = typeof params.link === 'string' ? params.link : undefined
    const link = requested ? available.find(item => item.id === requested) : available[0]
    if (!link) return null
    return <button.component {...rest} props={props} />
  }) as typeof button.component
  return {
    ...openuiLibrary,
    components: {
      ...openuiLibrary.components,
      Button: { ...button, component },
    },
  }
}

function OpenUICard(props: {
  tool: string
  program: string
  context: AnswerContext
  invocation: AnswerInvocation
  rowLinks: readonly { id: string, targetTool: string }[]
}): ReactNode {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const snapshotRef = useRef<Snapshot | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string>()
  const [failure, setFailure] = useState<string>()
  const availableLinks = useMemo(
    () => props.rowLinks.filter(link => props.context.tools.includes(link.targetTool)),
    [props.context.tools, props.rowLinks],
  )
  const library = useMemo(() => rowAwareLibrary(availableLinks), [availableLinks])

  // Renderer 在整个卡片生命周期内持有同一份 provider。首屏读快照，之后才走受限重查。
  const [toolProvider] = useState(() => ({
    [props.tool]: async (args: Record<string, unknown>) => {
      try {
        if (!snapshotRef.current) {
          if (!props.context.openUI) throw new Error('当前宿主不支持 OpenUI 展示')
          const opened = await props.context.openUI({
            tool: props.tool, args, toolArgs: props.invocation.args, callId: props.invocation.callId,
          })
          snapshotRef.current = opened
          setSnapshot(opened)
          return opened.data
        }
        if (!props.context.queryUI) throw new Error('当前宿主不支持筛选重查')
        const next = await props.context.queryUI({ callId: props.invocation.callId, args })
        snapshotRef.current = next
        setSnapshot(next)
        return next.data
      } catch (error) {
        setFailure(error instanceof Error ? error.message : '查询失败')
        throw error
      }
    },
  }))
  void snapshot

  async function onAction(event: { type: string, params: Record<string, unknown> }) {
    if (event.type !== 'agentic_row') return
    if (busy) return
    const rowId = event.params.rowId
    const requested = typeof event.params.link === 'string' ? event.params.link : undefined
    const link = requested ?? availableLinks[0]?.id
    if (!link) {
      setActionError('这个结果没有可用的行入口')
      return
    }
    setBusy(true)
    setActionError(undefined)
    try {
      if (!props.context.openRow) throw new Error('当前宿主不支持行入口')
      const result = await props.context.openRow({
        callId: props.invocation.callId, link, rowId,
      })
      if (result.status !== 'ok') throw new Error(result.message ?? '打开失败')
      props.context.opened()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '打开失败')
    } finally {
      setBusy(false)
    }
  }

  if (failure) {
    return <div className="agentic-openui-error" role="alert">
      <strong>查询卡片不可用</strong>
      <span>{failure}</span>
    </div>
  }

  return <div className="agentic-openui-card" aria-busy={busy}>
    <Renderer.Root
      response={props.program}
      library={library}
      toolProvider={toolProvider}
      isStreaming={false}
      onAction={event => { void onAction(event) }}
      onError={(errors) => {
        const first = errors.find(error => error.severity !== 'warning')
        if (first) setFailure(first.message)
      }}
    >
      <Renderer.Content />
      <Renderer.QueryLoading>
        <div className="agentic-openui-note" role="status">正在查询…</div>
      </Renderer.QueryLoading>
      <Renderer.QueryError>
        <div className="agentic-openui-error" role="alert">
          <strong>查询失败</strong>
          <span>请调整条件或稍后重试。</span>
          <Renderer.Retry>重试</Renderer.Retry>
        </div>
      </Renderer.QueryError>
    </Renderer.Root>
    {actionError && <div className="agentic-openui-error" role="alert">{actionError}</div>}
  </div>

}

export function createOpenUIAnswer(options: OpenUIAnswerOptions) {
  const rowLinks = options.rowLinks ?? []
  return defineAnswerRenderer({
    tool: options.tool,
    demo: options.demo,
    programOf: argsRaw => programFromArgs(argsRaw, options.tool, options.filters),
    mount(container, program, context, invocation) {
      const releaseStyles = retainStyles()
      const host = document.createElement('div')
      host.className = 'agentic-openui-root'
      container.replaceChildren(host)
      const root = createRoot(host)
      try {
        flushSync(() => root.render(
          <OpenUICard tool={options.tool} program={program} context={context} invocation={invocation} rowLinks={rowLinks} />,
        ))
      } catch (error) {
        root.unmount()
        host.remove()
        releaseStyles()
        throw error
      }
      return () => {
        root.unmount()
        host.remove()
        releaseStyles()
      }
    },
  })
}

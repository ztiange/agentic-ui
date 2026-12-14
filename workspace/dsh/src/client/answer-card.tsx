import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatNodeViewProps, PresentationInjected } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { AnswerContext, AnswerRenderer } from '../../../../src/client.ts'
import { answerToolArgs } from './answer'

type AssistantProps = ChatNodeViewProps<'assistant-step'> & InjectFace<PresentationInjected>

/**
 * 仅在交互工作台挂载期间包装 DSH 的原生回答。插槽表擦除了组件和 inject 类型，
 * 一起沿用原生注册的展示策略、语言与组件，避免复制 Markdown、思考和图片的渲染逻辑。
 * 具体渲染由已登记应用提供；没有任何回答扩展时不注册。
 */
export function registerAnswerViews(
  ctx: ClientContext,
  session: { sessionId: string, tools: string[] },
  onOpened: () => void,
  renderers: readonly AnswerRenderer[],
) {
  const { sessionId, tools } = session
  const byTool = new Map(renderers.filter(item => tools.includes(item.tool)).map(item => [item.tool, item]))
  if (!byTool.size) return
  const name = 'conversation.chat.node'
  const key = 'assistant-step'
  const native = ctx.slots.entriesOfSlot(name).find(entry => entry.options.key === key)
  if (!native || native.locale !== 'chat' || !native.inject || (native.options.priority ?? 0) !== 0) return
  const NativeStep = native.component as (props: AssistantProps) => ReactNode
  const inject = native.inject as unknown as (id: AssistantProps['sessionId']) => PresentationInjected

  function AssistantStepView(props: AssistantProps): ReactNode {
    const { node, groupPart, turnProcess } = props
    const { location, data } = node
    const call = props.sessionId === sessionId && (location.kind === 'step' || location.kind === 'turn')
      ? answerToolArgs(data, location.turn.steps, groupPart, turnProcess?.spec.answerStep)
      : undefined
    const renderer = call ? byTool.get(call.tool) : undefined
    // 流式文本可能每个 token 都更新。相同入参只解析一次，等回答确定后再挂载。
    const program = useMemo(() => {
      if (!renderer || !call?.argsRaw) return null
      try { return renderer.programOf(call.argsRaw) } catch { return null }
    }, [renderer, call?.argsRaw])
    const fallback = <NativeStep {...props} />
    if (!renderer || !program || !call) return fallback
    if (data.status === 'running') return null
    return <AnswerCard session={session} renderer={renderer} program={program} call={call}
      onOpened={onOpened} fallback={fallback} />
  }

  return ctx.slots.register({ name, key, locale: 'chat', priority: -1, inject }, AssistantStepView)
}

function AnswerCard({ session, renderer, program, call, onOpened, fallback }: {
  session: { sessionId: string, tools: string[] }
  renderer: AnswerRenderer
  program: string
  call: { callId: string, argsRaw: string }
  onOpened: () => void
  fallback: ReactNode
}): ReactNode {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let active = true
    const context: AnswerContext = {
      ...session,
      callTool: async (name, args) => {
        const response = await fetch('/agentic-workspace/query', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, args, sessionId: session.sessionId }),
        })
        const body = await response.json()
        if (!response.ok || !body.ok) throw new Error(body.message ?? '工具调用失败')
        return body.result
      },
      openUI: async input => {
        const response = await fetch('/agentic/openui/open', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...input, sessionId: session.sessionId }),
        })
        const body = await response.json()
        if (!response.ok || !body.ok) throw new Error(body.message ?? '展示快照不可用')
        return body
      },
      queryUI: async input => {
        const response = await fetch('/agentic/openui/query', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...input, sessionId: session.sessionId }),
        })
        const body = await response.json()
        if (!response.ok || !body.ok) throw new Error(body.message ?? '重新查询失败')
        return body
      },
      openRow: async input => {
        const response = await fetch('/agentic/openui/row', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...input, sessionId: session.sessionId }),
        })
        const body = await response.json()
        if (!response.ok || !body.ok) throw new Error(body.message ?? '打开失败')
        return body.result
      },
      opened: () => { if (active) onOpened() },
    }
    let dispose: (() => void) | undefined
    try {
      const outer = JSON.parse(call.argsRaw)
      const args = outer && typeof outer === 'object' && !Array.isArray(outer)
        ? Object.fromEntries(Object.entries(outer).filter(([key]) => key !== 'card'))
        : {}
      dispose = renderer.mount(host, program, context, { callId: call.callId, args })
    } catch {
      setFailed(true)
    }
    return () => { active = false; dispose?.(); host.replaceChildren() }
  }, [session, renderer, program, onOpened, call.callId, call.argsRaw])
  return failed ? fallback : <div className="hw-answer-extension" ref={hostRef} />
}

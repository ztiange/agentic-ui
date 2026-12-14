/**
 * 通用的回答扩展选择：从本轮步骤快照找最后一次已登记工具的调用入参。
 * 工具步可能从未挂载（折叠、历史回放，或只有 tool-call），因此读快照而非渲染顺序。
 * 混合工具、图片、中断或非最终回答时返回 undefined，沿用原生答复。
 */
interface AssistantStep {
  turn: number
  step: number
  status: string
  blocks: readonly { kind: string; callId?: string; name?: string; argsRaw?: string }[]
}

interface TurnStep {
  step: number
  data: { get(key: 'assistant-step'): AssistantStep | undefined }
}

export function answerToolArgs(
  answer: AssistantStep,
  steps: readonly TurnStep[],
  groupPart: string | undefined,
  answerStep: number | null | undefined,
): { tool: string; argsRaw: string; callId: string } | undefined {
  if (answer.status === 'interrupted' || answer.step !== (answerStep ?? steps.at(-1)?.step)) return
  if (groupPart !== 'response' && !(groupPart === undefined && answerStep === answer.step)) return
  if (answer.blocks.some(block => block.kind !== 'text' && block.kind !== 'reasoning')) return

  let latest: { tool: string; argsRaw: string; callId: string } | undefined
  for (const step of steps) {
    if (step.step >= answer.step) continue
    const data = step.data.get('assistant-step')
    if (data?.turn !== answer.turn || data.status !== 'settled') continue
    for (const block of data.blocks) {
      if (block.kind !== 'tool-call') continue
      if (!block.name || !block.callId || (latest && latest.tool !== block.name)) return
      latest = { tool: block.name, argsRaw: block.argsRaw ?? '', callId: block.callId }
    }
  }
  return latest
}

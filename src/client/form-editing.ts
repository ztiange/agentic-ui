import { createElement as h, useEffect, useRef, useState, type CSSProperties } from 'react'
import type {
  ExpectedValue, FormMountContext, FormProposalView, FormState, Issue, ProposalItem,
} from '../form/types.ts'
import { createApplyRequestIds, type ApplyRequestIds } from '../form/browser.ts'

type Props = {
  sessionId: string
  form?: FormState
  formMount?: FormMountContext
  compact?: boolean
}

type ReviewState = {
  proposalId: string
  reviewId?: string
  items: ProposalItem[]
  conflicts: string[]
}

const panelStyle: CSSProperties = {
  display: 'grid', gap: 8, padding: 12, borderRadius: 10,
  border: '1px solid #bed1fb', background: '#f2f7ff', color: '#192d49',
}
const conflictStyle: CSSProperties = {
  ...panelStyle, border: '1px solid #f0c36b', background: '#fff8e8',
}
const rowStyle: CSSProperties = { display: 'grid', gap: 2, padding: '4px 0' }
const valueStyle: CSSProperties = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
const actionsStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }

function present(value: ExpectedValue): string {
  if (!value.exists) return '（未填写）'
  if (typeof value.value === 'string') return value.value === '' ? '（空字符串）' : value.value
  if (value.value === null) return 'null'
  if (typeof value.value === 'object') return JSON.stringify(value.value, null, 2)
  return String(value.value)
}

function labelOf(form: FormState | undefined, path: string): string {
  const schema = form?.editing?.descriptor?.schema as Record<string, any> | undefined
  const properties = schema?.properties as Record<string, any> | undefined
  if (path.startsWith('/') && !path.slice(1).includes('/')) {
    const key = path.slice(1).replaceAll('~1', '/').replaceAll('~0', '~')
    const description = properties?.[key]?.description ?? properties?.[key]?.title
    if (typeof description === 'string' && description.trim()) return `${description}（${path}）`
  }
  return path
}

function itemsFromView(view: FormProposalView): ProposalItem[] {
  if (view.items?.length) return view.items
  return view.paths.map(path => ({
    path,
    original: { path, exists: false },
    current: { path, exists: false },
    proposed: { path, exists: false },
    state: view.conflicts.includes(path) ? 'conflict' : 'ready',
  }))
}

/**
 * 两个宿主共用的确认界面：只展示差异和冲突，用户确认后才调用局部更新。
 * 旧表单的 v4 建议仍由各自组件处理，这里仅处理协商出的 FormEditingState。
 */
export function FormProposalPanel({ form, formMount }: Props) {
  const proposal = form?.editing?.supported && form.editing.ready ? form.editing.proposal : undefined
  const [review, setReview] = useState<ReviewState | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const requestIds = useRef<ApplyRequestIds | null>(null)
  if (!requestIds.current) requestIds.current = createApplyRequestIds()

  useEffect(() => {
    setReview(proposal ? {
      proposalId: proposal.proposalId,
      items: itemsFromView(proposal),
      conflicts: proposal.conflicts.slice(),
    } : null)
    setMessage('')
    setBusy(false)
  }, [proposal?.proposalId])

  if (!proposal || !formMount?.request || done === proposal.proposalId) return null
  const active = review?.proposalId === proposal.proposalId ? review : null
  const items = active?.items ?? itemsFromView(proposal)
  const conflicts = active?.conflicts ?? proposal.conflicts
  const hasConflict = conflicts.length > 0

  async function run(task: () => Promise<void>) {
    setBusy(true)
    setMessage('')
    try {
      await task()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '表单操作失败')
    } finally {
      setBusy(false)
    }
  }

  function succeed(proposalId: string) {
    setDone(proposalId)
    setReview(null)
  }

  async function sendApply(body: Record<string, unknown>): Promise<Record<string, any>> {
    const ids = requestIds.current!
    const key = [proposal!.proposalId, body.decision ?? 'apply', body.reviewId ?? ''].join('\u0000')
    const requestId = ids.forRequest(key)
    try {
      const result = await formMount!.request!('apply', { ...body, requestId })
      // 写入结果未知时保留编号，重试必须交给适配器按 requestId 核实，不能换编号重放。
      if (!(result.state === 'rejected' && result.uncertain === true)) ids.complete(key)
      return result
    } catch (error) {
      // 4xx 是确定的拒绝或冲突；网络失败、5xx 与回执丢失时保留编号供重试核实。
      const status = (error as { status?: unknown })?.status
      if (typeof status === 'number' && status < 500) ids.complete(key)
      throw error
    }
  }

  async function applyProposal() {
    let reviewId = active?.reviewId
    if (hasConflict && !reviewId) {
      const checked = await sendApply({ proposalId: proposal!.proposalId })
      if (checked.state === 'conflict' && typeof checked.reviewId === 'string') {
        reviewId = checked.reviewId
        setReview({
          proposalId: proposal!.proposalId,
          reviewId,
          items: checked.items ?? items,
          conflicts: checked.conflicts ?? checked.paths ?? [],
        })
      } else if (checked.state === 'rejected') {
        const issues = Array.isArray(checked.issues) ? checked.issues as Issue[] : []
        const reason = issues[0]?.message ?? '表单拒绝了这次更新'
        throw new Error(checked.uncertain === true ? `${reason}；请重试核实，不会重复写入` : reason)
      } else {
        succeed(proposal!.proposalId)
        return
      }
    }
    const result = await sendApply({
      proposalId: proposal!.proposalId,
      ...(hasConflict ? { decision: 'use-proposal' } : {}),
      ...(reviewId ? { reviewId } : {}),
    })
    if (result.state === 'conflict') {
      setReview({
        proposalId: proposal!.proposalId,
        reviewId: result.reviewId,
        items: result.items ?? items,
        conflicts: result.conflicts ?? result.paths ?? [],
      })
      return
    }
    if (result.state === 'rejected') {
      const issues = Array.isArray(result.issues) ? result.issues as Issue[] : []
      const reason = issues[0]?.message ?? '表单拒绝了这次更新'
      throw new Error(result.uncertain === true ? `${reason}；请重试核实，不会重复写入` : reason)
    }
    succeed(proposal!.proposalId)
  }

  async function keepCurrent() {
    await sendApply({
      proposalId: proposal!.proposalId,
      decision: 'keep-current',
      ...(active?.reviewId ? { reviewId: active.reviewId } : {}),
    })
    succeed(proposal!.proposalId)
  }

  async function dismiss() {
    await formMount!.request!('dismiss', { proposalId: proposal!.proposalId })
    succeed(proposal!.proposalId)
  }

  return h('section', { 'aria-label': '表单建议', style: hasConflict ? conflictStyle : panelStyle },
    h('strong', null, hasConflict ? '当前内容与建议冲突' : '助手提出了表单修改建议'),
    items.map(item => {
      const conflict = conflicts.includes(item.path) || item.state === 'conflict'
      return h('div', { key: item.path, style: rowStyle },
        h('b', null, labelOf(form, item.path)),
        conflict && h('small', { style: { color: '#9a5b00' } },
          `读取时为「${present(item.original)}」，现在是「${present(item.current)}」，建议改为「${present(item.proposed)}」。`),
        h('div', { style: valueStyle },
          !conflict && item.state === 'satisfied'
            ? `已满足：${present(item.proposed)}`
            : `${present(item.original)} → ${present(item.proposed)}`),
        conflict && h('div', { style: valueStyle },
          h('small', null, `保留当前：${present(item.current)}；使用建议：${present(item.proposed)}`)),
      )
    }),
    h('div', { style: actionsStyle },
      hasConflict
        ? [
            h('button', { key: 'use', type: 'button', disabled: busy, onClick: () => void run(applyProposal) }, '使用建议'),
            h('button', { key: 'keep', type: 'button', disabled: busy, onClick: () => void run(keepCurrent) }, '保留当前内容'),
          ]
        : [
            h('button', { key: 'apply', type: 'button', disabled: busy, onClick: () => void run(applyProposal) }, '采用'),
            h('button', { key: 'dismiss', type: 'button', disabled: busy, onClick: () => void run(dismiss) }, '忽略'),
          ],
    ),
    message && h('div', { role: 'alert', style: { color: '#a33' } }, message),
  )
}

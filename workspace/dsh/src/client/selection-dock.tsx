/**
 * Composer 上方的「已加入对话」引用条（`conversation.input.dock`，session 作用域）。
 *
 * Add to Chat 的完整形态：人把界面条目加进对话后，在输入框旁就能看见加了什么、
 * 逐项移除或清空 —— 否则「已添加」只回显在左栏，注意力在 Composer 时容易以为
 * 没生效。与左栏同读一份镜像（selection-store），输入框与插件组件的移除操作共用提交函数。
 *
 * 选中是「待发附件」：只随下一条消息的 prompt 带入一次，发送后宿主消费并广播
 * `selection-changed`（空 items），引用条与左栏标记随之一起消失。
 * 只在「当前会话」有选中时渲染；别的会话、没有选中都返回 null，不占位。
 * 选中不是对话消息：条目不进消息流（见 README §7.1）。
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { InputZone } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { messageOf } from './format'
import { saveSelection, useSelectionMirror } from './selection-store'

export function SelectionDock(props: InputZone): ReactNode {
  const mirror = useSelectionMirror()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const sessionId = typeof props.session?.sessionId === 'string' ? props.session.sessionId : ''
  const active = mirror.sessionId !== null && mirror.items.length > 0 && mirror.sessionId === sessionId

  /** 一次整体提交；成功后镜像由 store 更新，chip 随之增减，失败就地提示。 */
  async function submit(items: { id: string; label: string }[]): Promise<void> {
    const ownerSessionId = mirror.sessionId
    const surface = mirror.surface
    if (ownerSessionId === null || surface === null) return
    setBusy(true)
    try {
      await saveSelection(ownerSessionId, surface, items)
      setNote(null)
    } catch (error) {
      setNote(`没改成：${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  if (!active) return null

  return (
    <div className="hw-dock">
      <span className="hw-chips-label">
        已加入对话 · {mirror.items.length} 项
      </span>
      {mirror.items.map((item) => (
        <span className="hw-chip" key={item.id} title={item.id}>
          <span>{item.label}</span>
          <button
            type="button"
            className="hw-chip-x"
            title="移出对话"
            disabled={busy}
            onClick={() => void submit(mirror.items.filter((other) => other.id !== item.id))}
          >
            ×
          </button>
        </span>
      ))}
      <button type="button" className="hw-chip-clear" disabled={busy} onClick={() => void submit([])}>
        清空
      </button>
      <span className="hw-dock-note">{note ?? '随下一条消息带入 · 选中是指向，不是事实'}</span>
    </div>
  )
}

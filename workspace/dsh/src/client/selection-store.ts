// 侧栏和会话输入框共享一个镜像。切换时立即清空，连接后再从宿主读取本会话的待发引用。
import { PROTOCOL_VERSION } from '../../../../src/protocol.ts'
import { useSyncExternalStore } from 'react'

export interface SelectionItem {
  id: string
  label: string
}

export interface SelectionMirror {
  sessionId: string | null
  surface: string | null
  /** 已加入对话的条目；空数组 = 这个会话没有选中。 */
  items: SelectionItem[]
}

/** 与 index.tsx 同源（示例壳固定前缀）；选中路由由框架注册。 */
const API = '/agentic'

const EMPTY: SelectionMirror = { sessionId: null, surface: null, items: [] }

let mirror: SelectionMirror = EMPTY
let revision = 0
const listeners = new Set<() => void>()

function publish(next: SelectionMirror): void {
  revision += 1
  mirror = next
  for (const listener of listeners) listener()
}

/** 订阅镜像：面板与引用条都用这个 hook，读到的是同一份。 */
export function useSelectionMirror(): SelectionMirror {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => mirror,
  )
}

/** 收到 SSE `selection-changed`：照单更新镜像；条目不合法就当归零。 */
export function applySelectionEvent(event: any): void {
  publish({
    sessionId: typeof event?.sessionId === 'string' ? event.sessionId : null,
    surface: typeof event?.surface === 'string' ? event.surface : null,
    items: Array.isArray(event?.items)
      ? event.items
          .filter((item: any) => typeof item?.id === 'string')
          .map((item: any) => ({ id: item.id, label: typeof item.label === 'string' ? item.label : item.id }))
      : [],
  })
}

// SSE 或用户操作比快照响应更新时，不能用旧快照覆盖当前选择。
export async function restoreSelection(sessionId: string) {
  const before = revision
  const response = await fetch('/agentic-workspace/selection?sessionId=' + encodeURIComponent(sessionId))
  const body = await response.json()
  if (before !== revision) return
  if (!response.ok || !body.ok || body.sessionId !== sessionId) throw new Error('待发引用读取失败')
  applySelectionEvent({ ...body.selection, sessionId })
}

/** client fiber 卸载时归零：重新加载后不留上一条会话的 chips。 */
export function resetSelectionMirror(): void {
  publish(EMPTY)
}

/**
 * 「添加到对话」的唯一提交口：POST 一次整体覆盖（空数组 = 清空）。
 * 成功后写镜像；失败把错误抛回调用方，由界面就地提示（不在这里吞掉）。
 */
export async function saveSelection(
  ownerSessionId: string,
  surface: string,
  items: SelectionItem[],
): Promise<void> {
  if (ownerSessionId === '' || surface === '') throw new Error('事件里没有会话或面，无法提交选中')
  const before = revision
  const response = await fetch(`${API}/selection`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-agentic-protocol': String(PROTOCOL_VERSION) },
    body: JSON.stringify({ sessionId: ownerSessionId, surface, items }),
  })
  /** 响应体可能不是 JSON（栅栏 503 之类）：统一按「拿不到 ok」处理。 */
  const body: any = await response.json().catch(() => null)
  // SSE、会话切换或组件卸载已推进镜像，丢弃迟到的 HTTP 响应。
  if (before !== revision) return
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.message === 'string' ? body.message : `POST /agentic/selection 返回 ${response.status}`)
  }
  publish({
    sessionId: ownerSessionId,
    surface: typeof body.surface === 'string' ? body.surface : null,
    items: Array.isArray(body.items) ? body.items : [],
  })
}

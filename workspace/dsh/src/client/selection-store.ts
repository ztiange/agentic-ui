/**
 * 会话选中的壳侧镜像：左栏 workspace 与 Composer 引用条共用一份。
 *
 * 为什么是模块级而不是 React state：两个组件注册在不同的插槽里，不在彼此的
 * React 树中，props 传不过去；而选中本身是「会话单份」的壳级状态。写入口
 * 只有四处：POST 成功、SSE `selection-changed`、宿主消费后广播的空事件
 * （随下一条消息带入一次即清除）、fiber 卸载时归零 —— 与框架侧
 * 「新选择整体覆盖旧选择」同口径。只做回显，不做恢复（刷新后镜像清空，
 * 框架那一份仍在或已被消费，两种情况界面都不补历史）。
 */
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
const listeners = new Set<() => void>()

function publish(next: SelectionMirror): void {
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
  const response = await fetch(`${API}/selection`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: ownerSessionId, surface, items }),
  })
  /** 响应体可能不是 JSON（栅栏 503 之类）：统一按「拿不到 ok」处理。 */
  const body: any = await response.json().catch(() => null)
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.message === 'string' ? body.message : `POST /agentic/selection 返回 ${response.status}`)
  }
  publish({
    sessionId: ownerSessionId,
    surface: typeof body.surface === 'string' ? body.surface : null,
    items: Array.isArray(body.items) ? body.items : [],
  })
}

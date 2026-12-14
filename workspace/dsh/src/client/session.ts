/**
 * 会话引用：retain / 换代 / 释放。
 *
 * 与 rmb-edl 仓库 app/agent/dsh/src/client/session.ts 同一套时序（示例复用同一份经验）：
 * - 换会话时把上一代引用先「退下来」，等新的一代提交之后的那次 effect 再释放；
 *   先 release 会让还挂在树上的旧 Provider 子树读到已释放的引用并抛错。
 * - 卸载时延迟一拍释放，避开 StrictMode 的重挂载窗口。
 */
import { useEffect, useRef, useState } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'

export type SessionRef = ReturnType<ClientContext['sessions']['retain']>
type RetainSource = Parameters<ClientContext['sessions']['retain']>[1]['source']

/** 本插件的引用来源；与 DSH 自带来源区分，便于排查引用泄漏。 */
export const REFERENCE_SOURCE = 'helloWorkspace' as RetainSource

/**
 * 跟随会话 id 维护一个活引用。
 * @param ctx client context（apply 期间就位，之后同一对象不变，按值比较即可）
 * @param sessionId 当前要显示的会话；null 表示没有
 * @param onError 引用拿不到时的回调
 * @returns 可直接交给 `SessionProvider` 的引用
 */
export function useSessionReference(
  ctx: ClientContext | null,
  sessionId: string | null,
  onError: (message: string) => void,
): SessionRef | null {
  const [reference, setReference] = useState<SessionRef | null>(null)
  const live = useRef<SessionRef | null>(null)
  /** 本次提交刚退下来的引用，下一次提交后才释放。 */
  const stepping = useRef<SessionRef[]>([])
  /** 上一轮退下来、已经可以释放的引用。 */
  const drainable = useRef<SessionRef[]>([])

  useEffect(() => {
    const client = ctx
    if (!client || sessionId === null) {
      const previous = live.current
      live.current = null
      if (previous !== null) stepping.current.push(previous)
      setReference(null)
      return
    }
    let cancelled = false
    const acquire = async () => {
      const sessions = client.sessions
      if (!Object.hasOwn(sessions.list.getSnapshot().byId, sessionId)) {
        await sessions.refresh()
        if (cancelled) return
      }
      const next = sessions.retain(sessionId as SessionRef['sessionId'], { source: REFERENCE_SOURCE })
      const previous = live.current
      live.current = next
      setReference(next)
      if (previous !== null) stepping.current.push(previous)
    }
    void acquire().catch(error => {
      if (cancelled) return
      onError(`会话 ${sessionId} 无法打开：${error instanceof Error ? error.message : String(error)}`)
      setReference(null)
    })
    return () => {
      cancelled = true
    }
  }, [sessionId, ctx, onError])

  // 每次提交后释放上一轮退下来的引用：此时它的替代者（或 null）已经渲染完成。
  useEffect(() => {
    const ready = drainable.current.splice(0)
    drainable.current = stepping.current
    stepping.current = []
    if (ready.length === 0) return
    setTimeout(() => {
      for (const ref of ready) releaseQuietly(ref)
    }, 0)
  })

  // 卸载：延迟一拍，避开 StrictMode 的重挂载窗口
  useEffect(
    () => () => {
      const final = live.current
      live.current = null
      if (final === null) return
      setTimeout(() => releaseQuietly(final), 0)
    },
    [],
  )

  return reference?.sessionId === sessionId ? reference : null
}

function releaseQuietly(reference: SessionRef): void {
  try {
    reference.release()
  } catch {
    // 已经释放过：重复释放不是错误，也不需要惊动用户
  }
}

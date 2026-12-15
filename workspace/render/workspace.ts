import { workspaceRequest } from '../../src/client.ts'
import { createFormSessionClient } from '../../src/form/browser.ts'

type Task = { id: string, title: string }
export type Navigation = { tasks: Task[], continuous: boolean }
type Handlers = {
  render(event: any): void
  focus(sessionId: string): void
  tasks(nav: Navigation): void
  error(message: string): void
}

/** 两个宿主共用断线恢复、待办切换与快照时序。迟到的快照不能覆盖较新的导航。 */
export function workspaceConnection(id: string, handlers: Handlers) {
  let active = true
  let sequence = 0
  let loaded = false
  let loading = false
  let taskEnabled = false
  const forms = createFormSessionClient(id)
  const request = (path: string, body?: Record<string, unknown>) => workspaceRequest(path, id, body)
  function fail(error: unknown) { if (active) handlers.error(String(error)) }
  function deliver(event: any) {
    forms.observe(event)
    handlers.render(event)
  }
  async function tasks() {
    const data = await request('/agentic-tasks')
    if (active) {
      taskEnabled = true
      handlers.tasks(data)
    }
  }
  async function choose(params: Record<string, unknown>) {
    if (loading || !active) return
    loading = true
    try {
      const data = await request('/agentic-tasks', params)
      if (!active) return
      if (data.sessionId && data.sessionId !== id) handlers.focus(data.sessionId)
      else await tasks()
    } catch (e) { fail(e) } finally { loading = false }
  }
  async function refresh() {
    const start = ++sequence
    const { current } = await request('/agentic/workspace')
    if (!active || sequence !== start) return
    if (current || loaded) deliver(current ? { ...current, sessionId: id } : null)
    loaded = !!current
  }
  return {
    connect(withTasks: boolean) {
      void refresh().catch(fail)
      if (withTasks) void tasks().catch(fail)
    },
    /** 宿主侧动作（如卡片打开工单）改变了工作区后，重读快照刷新左栏。 */
    refresh() { void refresh().catch(fail) },
    receive(event: any) {
      if (!active || event.sessionId !== id) return
      if (forms.receive(event)) return
      if (event.kind === 'session-focus') handlers.focus(event.nextSessionId)
      if (event.kind === 'navigate') {
        sequence++
        loaded = true
        deliver(event)
      } else if (['committed','workspace-changed','proposal','proposal-settled'].includes(event.kind)) {
        void refresh().catch(fail)
        if (taskEnabled && event.kind === 'committed') void choose({ advance: true })
      }
    },
    choose,
    back: () => request('/agentic/back', {}).catch(fail),
    close() { active = false; forms.dispose() },
    get connectionId() { return forms.connectionId },
    formMountFor(event: any) { return forms.formMountFor(event) },
    captureForm(contextRef?: string) { return forms.capture(contextRef, 'send') },
    referenceForm() { return forms.reference() },
    forms,
  }
}

/** 宿主负责列表、连续办理和切换会话。核心运行时只负责会话及其工作区。 */
import { createTaskDriver } from '../src/task-driver.ts'
import type { Runtime, SessionRef } from '../src/runtime.ts'
import type { UIHostPort } from '../src/ports.ts'
import { AgenticError } from '../src/protocol.ts'
import { sendJson, sendError, readJsonBody, requireText, methodNotAllowed } from '../src/http.ts'
import type { createTicketsCapability } from '../capabilities/tickets/capability.ts'
import type { createDemoDomain } from './compose.ts'

export function mountTasks(port: UIHostPort, runtime: Runtime, domain: ReturnType<typeof createDemoDomain>) {
  const enabled = runtime.toolSpecs().map(t => t.name)
  const capability = domain.applications.find(app => app.id === 'support')?.capabilities
    .find((item): item is ReturnType<typeof createTicketsCapability> => item.id === 'tickets')
  if (!capability) return
  const [ticketOpen] = capability.tools
  const driver = createTaskDriver(domain.tasks, runtime)
  driver.register({
    taskType: 'ticket.triage', tool: ticketOpen, mapInput: () => ({}),
    getProfile: task => ({
      context: { title: task.title }, skills: ['ticket-diagnosis'],
      tools: [ticketOpen.id, 'greet_ui_weather_forecast'].filter(id => enabled.includes(id)),
    }),
  })
  const continuous = new Map<string, string>()
  function authorize(sessionId: string) {
    if (!runtime.toolSpecs(sessionId).some(t => t.name === ticketOpen.id)) {
      throw new AgenticError(403, 'session-forbidden', '当前会话不能办理工单')
    }
  }
  async function next(from: string): Promise<SessionRef | null> {
    continuous.delete(from)
    const opened = await driver.openNext()
    if (opened?.scope) continuous.set(opened.sessionId, opened.scope.id)
    return opened
  }
  const dispose = port.http.route('/agentic-tasks', async (req, res) => {
    if (port.http.fence(req, res)) return
    try {
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname !== '/agentic-tasks') throw new AgenticError(404, 'unknown-route', '未知待办路径')
      const { accountId } = await domain.identity()
      const body = req.method === 'POST' ? await readJsonBody(req) : {}
      const sessionId = requireText(req.method === 'GET'
        ? url.searchParams.get('sessionId') : body.sessionId, 'sessionId')
      authorize(sessionId)
      if (!port.session.canAccess(req, sessionId, accountId)) throw new AgenticError(403, 'session-forbidden', '会话不可用')
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, tasks: await driver.listTasks(), continuous: continuous.has(sessionId) })
      }
      if (req.method !== 'POST') return methodNotAllowed(res, 'GET, POST')
      let target: SessionRef | null = null
      if (body.advance === true) {
        const taskId = continuous.get(sessionId)
        if (taskId) {
          // 先领取本次推进，重复的提交事件不重复切换。
          continuous.delete(sessionId)
          const task = await domain.tasks.detail(taskId)
          if (task.id !== taskId) throw new AgenticError(409, 'task-blocked', '待办身份已变化')
          if (task.state === 'completed') target = await next(sessionId)
          else if (task.state === 'pending') continuous.set(sessionId, taskId)
        }
      } else if (body.next === true) target = await next(sessionId)
      else if (body.stop === true) continuous.delete(sessionId)
      else {
        target = await driver.openTask(requireText(body.taskId, 'taskId'))
        continuous.delete(sessionId)
        continuous.delete(target.sessionId)
      }
      sendJson(res, 200, { ok: true, sessionId: target?.sessionId ?? null })
    } catch (err) { sendError(res, err) }
  })
  return {
    dispose, driver,
    // DSH 的导航工具只接受当前会话，目标取自业务端列表。
    async start(sessionId: string) {
      authorize(sessionId)
      await runtime.workspaceFor({ sessionId }).current()
      const target = await next(sessionId)
      if (target) await runtime.focusSession({ sessionId }, target)
      return target ? '已打开待办，请在工作区办理。' : '没有待办。'
    },
  }
}

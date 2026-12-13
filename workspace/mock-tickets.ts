/** 单操作员内存业务端。更换后端只需提供 TicketService 和 TaskService。 */
import { randomUUID } from 'node:crypto'
import type { TicketService } from '../capabilities/tickets/capability.ts'
import type { Ticket } from '../capabilities/tickets/schema.ts'
import type { TaskService } from '../src/task-driver.ts'
import { AgenticError } from '../src/protocol.ts'

export function createMockTickets(actor: string, now = Date.now) {
  function item(id: string, title: string, description: string) {
    const data: Ticket = { id, title, description, state: 'pending', notes: [] }
    return { data, revision: 1, entry: randomUUID(), direct: randomUUID(), scoped: randomUUID(),
      task: { id: 'triage-' + id, type: 'ticket.triage', title } }
  }
  const items = [
    item('T-1001', '发票抬头需要修改', '客户希望修改上周订单的发票抬头，已提交新资料。'),
    item('T-1002', '核对重复扣款', '客户反映同一笔订单被扣款两次，请核对支付记录。'),
  ]
  const tasks: TaskService = {
    async list() { return items.filter(x => x.data.state === 'pending').map(x => ({ ...x.task })) },
    async detail(id) {
      const found = items.find(x => x.task.id === id)
      if (!found) throw new AgenticError(404, 'unknown-task', '没有这项待办')
      return { ...found.task, entryRef: found.entry, state: found.data.state === 'pending' ? 'pending' : 'completed' }
    },
  }
  const approvals = new Map<string, { fingerprint: string, expiresAt: number }>()
  const results = new Map<string, { fingerprint: string, data: { id: string, message: string } }>()
  const tickets: TicketService = {
    async read(id, { actorId, entryRef }) {
      const found = items.find(x => entryRef ? x.entry === entryRef : x.data.id === id)
      if (actorId !== actor || !found || (id && found.data.id !== id)) {
        throw new AgenticError(403, 'no-ticket', '工单不存在或当前入口无权访问')
      }
      const offers = found.data.state !== 'pending' ? [] : [
        { actionId: 'addNote', writable: ['note'] },
        ...(entryRef ? [{ actionId: 'triage', writable: ['decision', 'note'], requiresConfirmation: true }] : []),
      ]
      return { data: structuredClone(found.data), binding: {
        targetRef: entryRef ? found.scoped : found.direct, revision: String(found.revision), offers,
      } }
    },
    async write(input, ctx) {
      const { actorId, targetRef, actionId, submissionId, expectedRevision, credential } = ctx
      const found = items.find(x => x.direct === targetRef || x.scoped === targetRef)
      const reject = (reason: string) => ({ state: 'rejected' as const, reason })
      if (!found || actorId !== actor) return reject('无权操作')
      const permitted = actionId === 'triage' ? ['note', 'decision'] : ['note']
      if (Object.keys(input).some(key => !permitted.includes(key)) ||
          (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 500))) {
        return reject('动作材料不合法')
      }
      const fingerprint = JSON.stringify([actorId, targetRef, actionId, expectedRevision, submissionId, input])
      const prior = results.get(submissionId)
      if (prior) return prior.fingerprint === fingerprint
        ? { state: 'committed', data: { ...prior.data } } : reject('提交编号已使用')
      if (expectedRevision !== String(found.revision) || found.data.state !== 'pending') {
        return { state: 'conflict', reason: '工单已变化' }
      }
      if (actionId === 'triage' && targetRef === found.scoped && 'decision' in input &&
          ['accepted','rejected'].includes(input.decision)) {
        if (!credential) {
          for (const [key, item] of approvals) if (item.expiresAt <= now()) approvals.delete(key)
          const token = randomUUID()
          const expiresAt = now() + 60_000
          approvals.set(token, { fingerprint, expiresAt })
          return { state: 'pending', credential: token, expiresAt,
            summary: '确认' + (input.decision === 'accepted' ? '受理' : '退回') + '工单 ' + found.data.id + '？' }
        }
        const approval = approvals.get(credential)
        approvals.delete(credential)
        if (approval?.fingerprint !== fingerprint || approval.expiresAt <= now()) return reject('确认无效')
        found.data.state = input.decision
      } else if (actionId !== 'addNote' || !input.note?.trim() || 'decision' in input) return reject('操作不可用')
      if (input.note) found.data.notes.push(input.note)
      found.revision++
      const data = { id: found.data.id, message: actionId === 'triage' ? '已分诊' : '已保存备注' }
      results.set(submissionId, { fingerprint, data })
      return { state: 'committed', data: { ...data } }
    },
  }
  return { tasks, tickets }
}

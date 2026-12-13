import { randomUUID } from 'node:crypto'
import type { TaskService, TaskSnapshot } from './task-service.ts'

/** 一个实例代表同一办理人的一条待办。只保留最后一次确认。 */
export function mockTickets(now = Date.now) {
  const id = 'triage:T-1001'
  const since = new Date(now()).toISOString()
  let version = 1
  let canEditNote = true
  let result: { decision: string, note?: string } | undefined
  let pending: { credential: string, expires: number, material: string } | undefined

  function read(taskId: string): TaskSnapshot {
    if (taskId !== id) throw new Error('not-found')
    const target = { type: 'ticket', id: 'T-1001' }
    return {
      task: {
        id, type: 'ticket.triage', title: '打印机无法连接',
        status: result ? 'triaged' : 'open', since, target,
      },
      target,
      revision: String(version),
      asOf: new Date(now()).toISOString(),
      facts: { description: '更新系统后找不到打印机', ...result },
      blockedReason: result ? '已分诊' : null,
      actions: result ? [] : [{
        action: 'triage', label: '提交分诊', requiresConfirmation: true,
        writable: canEditNote ? ['decision', 'note'] : ['decision'],
      }],
    }
  }

  const service: TaskService = {
    async list() { return result ? [] : [read(id).task] },
    async detail(taskId) { return read(taskId) },
    async execute({ taskId, expectedRevision, action, input, credential }) {
      const snapshot = read(taskId)
      const offer = snapshot.actions.find(item => item.action === action)
      if (!offer) throw new Error('action-not-offered')
      if (snapshot.revision !== expectedRevision) throw new Error('stale-task')
      if (Object.keys(input).some(field => !offer.writable.includes(field))) throw new Error('bad-material')
      const { decision, note } = input
      if (decision !== 'accept' && decision !== 'reject') throw new Error('bad-material')
      if (note !== undefined && (typeof note !== 'string' || note.length > 200)) throw new Error('bad-material')

      const material = JSON.stringify([taskId, expectedRevision, action, decision, note])
      if (credential === undefined) {
        pending = { credential: randomUUID(), expires: now() + 60_000, material }
        return {
          ok: false, needConfirmation: true,
          confirmation: {
            summary: { ticket: snapshot.target?.id, decision, note },
            credential: pending.credential, expiresAt: new Date(pending.expires).toISOString(),
          },
        }
      }
      if (!pending || pending.credential !== credential) throw new Error('confirmation-invalid')
      const check = pending
      pending = undefined
      if (now() >= check.expires || material !== check.material) throw new Error('confirmation-invalid')
      result = { decision, note }
      version++
      return { ok: true, data: { status: 'triaged' } }
    },
  }

  // 只供测试模拟外部变化，不是 TaskService 的第四个方法。
  return { service, restrictNote() { canEditNote = false; version++ } }
}

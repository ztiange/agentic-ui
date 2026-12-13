/** 独立业务系统的原始返回格式。接入时由能力转换成 Executor 的结果。 */
export type BusinessResult = { ok: true, data: unknown } | {
  ok: false, needConfirmation: true,
  confirmation: { summary: Record<string, unknown>, credential: string, expiresAt: string }
}

/** 需要业务数据的交互才用这个接口。服务端在创建实例时固定身份和访问范围。 */
export type Snapshot = {
  facts: Record<string, unknown>
  revision: string
  actions: { action: string, label?: string, writable: string[], requiresConfirmation?: boolean }[]
}

export type Submission = {
  action: string
  input: Record<string, unknown>
  expectedRevision: string
  credential?: string
}

export interface BusinessPort {
  read(): Promise<Snapshot>
  execute?(request: Submission): Promise<BusinessResult>
}

/** 可独立运行的直接入口。用户给工单添加备注，无需先领取待办。 */
export function mockTicket(): BusinessPort {
  const notes: string[] = []
  return {
    async read() {
      return {
        facts: { ticketId: 'T-1001', description: '更新系统后找不到打印机', notes: [...notes] },
        revision: String(notes.length),
        actions: [{ action: 'addNote', writable: ['note'], requiresConfirmation: false }],
      }
    },
    async execute({ action, expectedRevision, input }) {
      if (action !== 'addNote') throw new Error('action-not-offered')
      if (expectedRevision !== String(notes.length)) throw new Error('stale-interaction')
      if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'note') ||
          typeof input.note !== 'string' || !input.note.trim() || input.note.length > 200) {
        throw new Error('bad-material')
      }
      notes.push(input.note.trim())
      return { ok: true, data: { count: notes.length } }
    },
  }
}

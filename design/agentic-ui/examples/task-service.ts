// 可选的任务扩展依赖通用交互接口。任务标识只在这一层解析。
import type { BusinessResult, BusinessPort, Snapshot, Submission } from './business-port.ts'

// 这是早期示例业务端自己的数据格式，运行时和任务驱动无需导入它。
type ObjectRef = { type: string, id: string }
type TaskRef = { id: string, type: string, title: string, status: string, since: string, target: ObjectRef }
export type TaskSnapshot = Snapshot & {
  task: TaskRef, target: ObjectRef, asOf: string, blockedReason: string | null
}

export type ActionRequest = Submission & { taskId: string }

/** 每次调用都在已认证的业务身份下执行。 */
export interface TaskService {
  list(): Promise<TaskRef[]>
  detail(taskId: string): Promise<TaskSnapshot>
  execute(request: ActionRequest): Promise<BusinessResult>
}

/** 工单分诊入口。宿主从可信绑定取得 taskId，业务服务在执行时再次核验。 */
export function triageDriver(service: TaskService, taskId: string): BusinessPort {
  return {
    async read() {
      const { task, target, facts, actions, revision, blockedReason } = await service.detail(taskId)
      if (task.id !== taskId || task.type !== 'ticket.triage' || target?.type !== 'ticket') {
        throw new Error('wrong-target')
      }
      return {
        facts: { ...facts, ticketId: target.id, blockedReason },
        revision,
        actions: blockedReason ? [] : actions.filter(item => item.action === 'triage'),
      }
    },
    async execute(request) {
      if (request.action !== 'triage') throw new Error('action-not-offered')
      return service.execute({ ...request, taskId })
    },
  }
}

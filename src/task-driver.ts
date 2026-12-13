/** 可选任务入口。列表顺序和办结状态来自业务服务。 */
import type { Fields, ToolRef } from './application.ts'
import type { Runtime, SessionProfile, SessionRef, ScopedSessionSpec } from './runtime.ts'
import { AgenticError, CODES } from './protocol.ts'

export type Task = { id: string, type: string, title: string }
export type TaskDetail = Task & { state: 'pending' | 'completed' | 'blocked', entryRef: string, reason?: string }
export interface TaskService {
  list(): Promise<Task[]>
  detail(taskId: string): Promise<TaskDetail>
}
export interface TaskRoute<I extends Fields> {
  taskType: string
  tool: ToolRef<I>
  mapInput(task: TaskDetail): I
  getProfile(task: TaskDetail): SessionProfile
}
export interface TaskDriver {
  register<I extends Fields>(route: TaskRoute<I>): void
  listTasks(): Promise<Task[]>
  openTask(taskId: string): Promise<SessionRef>
  openNext(): Promise<SessionRef | null>
}

export function createTaskDriver(tasks: TaskService, runtime: Pick<Runtime, 'openScoped'>): TaskDriver {
  const routes = new Map<string, (task: TaskDetail) => ScopedSessionSpec>()
  function register<I extends Fields>(route: TaskRoute<I>) {
    if (!route.taskType.trim() || routes.has(route.taskType)) {
      throw new AgenticError(500, CODES.badPlugin, '任务类型为空或重复 ' + route.taskType)
    }
    routes.set(route.taskType, task => ({
      scope: { type: task.type, id: task.id },
      title: task.title,
      profile: route.getProfile(task),
      entry: { toolId: route.tool.id, args: route.mapInput(task), entryRef: task.entryRef },
    }))
  }
  async function openTask(taskId: string) {
    const task = await tasks.detail(taskId)
    const route = routes.get(task.type)
    if (task.id !== taskId || !route || task.state !== 'pending' || !task.entryRef?.trim()) {
      throw new AgenticError(409, CODES.taskBlocked, task.reason || '待办不可用或尚未登记入口')
    }
    return runtime.openScoped(route(task))
  }
  return {
    register, listTasks: () => tasks.list(), openTask,
    async openNext() {
      const first = (await tasks.list()).find(task => routes.has(task.type))
      return first ? openTask(first.id) : null
    },
  }
}

# Agentic UI 三模块设计

协议 v4 · 2026-12-13

**任务驱动决定进入哪条会话，运行时维护这条会话与工作区，能力定义可以展示什么、用户可以做什么。** 每条 Session 保有一份主要工作区状态。任务、主题和自由会话复用同一套运行时。

TypeScript 片段用于说明模块边界。完整声明见 [TaskDriver](../../src/task-driver.ts)、[Runtime](../../src/runtime.ts) 和 [Application](../../src/application.ts)。工作台操作与 [v4 线协议](../../README.md) 已接入开发页和 DSH。

## 01　模块依赖

```mermaid
classDiagram
    direction TB
    class TaskDriverModule["任务驱动 · 可选"] {
      TaskDriver
      TaskService
      TaskRoute
      Task
    }
    class RuntimeModule["运行时"] {
      Runtime
      Session
      WorkspaceState
      SessionProfile
    }
    class ApplicationModule["应用契约"] {
      Application / Capability
      Tool / ToolRef / Resolver
      Surface / View / Form
      Action / Executor
    }
    TaskDriverModule ..> RuntimeModule : 打开主题会话
    TaskDriverModule ..> ApplicationModule : 引用入口工具
    RuntimeModule ..> ApplicationModule : 解释能力定义
```

虚线箭头从使用方指向所依赖的类型。宿主在启动时装配具体实现，例如 DSH 适配器、天气能力、工单能力和可选任务驱动。宿主装配代码不进入三个模块的公共契约。

| 使用方 | 从其他模块引用的关键类型 |
|---|---|
| 任务驱动 | 从运行时引用 `Runtime`、`SessionProfile`、`ScopedSessionSpec`、`SessionRef`。从应用契约引用 `ToolRef`，明确每类任务的入口及其输入类型。 |
| 运行时 | 从应用契约引用 `Application`、`Capability`、`Tool`、`Resolver`、`Surface`、`View`、`Form`、`Action`、`Executor`，以及它们的输入输出契约。 |
| 应用契约 | 无上层类型依赖。具体能力可以通过注入的业务函数读取或提交数据。 |

**映射只声明一次。** 业务装配代码将任务类型绑定到能力导出的具体 Tool。任务驱动负责选择入口，运行时负责调用。能力与运行时都无需导入任务模块。

**OpenUI 是可选适配器。** Tool 通过 Surface 声明 `renderer: { type: 'openui' }` 和 `placement: 'conversation'` 后，[构建器](../../workspace/build.ts)才接入共享 [`src/openui/answer.tsx`](../../src/openui/answer.tsx)。Runtime 核心不导入 React 或 OpenUI，能力目录也不持有专属组件。Renderer 只读取 Runtime 保存的授权展示快照，并受工具声明约束。

## 02　任务驱动模块

**职责**　从业务端取得待办，按任务类型选择 Tool 和会话配置，直接调用 `Runtime.openScoped()` 唤起或恢复主题会话。

```mermaid
classDiagram
    direction TB
    class TaskDriver {
        register()
        listTasks()
        openTask()
        openNext()
    }
    class TaskService {
        list()
        detail()
    }
    class TaskRoute {
        taskType
        tool
        mapInput()
        getProfile()
    }
    class Runtime {
        <<runtime>>
        openScoped()
    }
    class ToolRef {
        <<application>>
        id
        resolver.input
    }
    TaskService --> Task : 返回
    TaskDriver --> TaskService : 读待办
    TaskDriver --> TaskRoute : 匹配
    TaskDriver ..> Runtime : 唤起
    TaskRoute ..> ToolRef : 引用
```

### 内部结构

| 类型 | 责任 |
|---|---|
| Task | 业务端提供的任务实例，以任务 ID 和类型定位。 |
| TaskService | 查询待办和详情。业务端决定排序、办理资格和办结状态。 |
| TaskRoute | 将任务类型映射到能力的 Tool，提供输入映射和会话配置。 |
| TaskDriver | 统一处理列表点击与会话唤起，并在连续办理时查找下一项。 |

### 关键类型 · task-driver.ts

任务驱动只调用 Runtime 的 `openScoped`。入口工具使用应用契约中的 `ToolRef<I>` 表达，`mapInput` 必须返回该工具接受的参数类型。

```ts
import type { Runtime, SessionProfile, SessionRef } from './runtime'
import type { ToolRef } from './application'

export type Task = {
  id: string
  type: string
  title: string
}

export type TaskDetail = Task & {
  state: 'pending' | 'completed' | 'blocked'
  entryRef: string
  reason?: string
}

export interface TaskService {
  list(): Promise<Task[]>
  detail(taskId: string): Promise<TaskDetail>
}

export interface TaskRoute<I extends Record<string, unknown>> {
  taskType: string
  tool: ToolRef<I>
  mapInput(task: TaskDetail): I
  getProfile(task: TaskDetail): SessionProfile
}

export interface TaskDriver {
  register<I extends Record<string, unknown>>(route: TaskRoute<I>): void
  listTasks(): Promise<Task[]>
  openTask(taskId: string): Promise<SessionRef>
  openNext(): Promise<SessionRef | null>
}

export declare function createTaskDriver(
  tasks: TaskService,
  runtime: Pick<Runtime, 'openScoped'>
): TaskDriver
```

`Pick` 只在编译时限制可调用的方法。宿主直接把现有 Runtime 实例传给 TaskDriver。注册时核对任务类型唯一、入口工具已安装且能打开 Form。缺少映射时提示该任务暂时无法办理。

### 两种唤起方式共用 openTask

1. **点击待办**　`openTask(taskId)` 重新获取详情并核对归属与可办状态。根据任务类型找到 TaskRoute，构造 ScopedSessionSpec，交给 `Runtime.openScoped`。
2. **依次办理**　用户明确要求连续办理后，`openNext()` 每次调用 `TaskService.list()`，按业务端当前顺序选择首个可办理项，再调用 `openTask`。没有待办时返回 null。发起会话只需记住连续办理意图和当前任务，待办清单始终由业务端维护。
3. **推进条件**　连续办理期间，工作区收到提交成功结果后，宿主请任务驱动重读当前任务。仍为 pending 时留在原会话，completed 才继续调用 `openNext()`。若用户已退出连续办理、任务被阻断、权限被撤销或读取失败，则停止自动推进。单独点击待办不会触发连续办理。

业务写入始终由用户从 Form 发起，交给 Action 的 Executor。TaskService 只负责查询任务。

## 03　运行时模块

**职责**　管理 Session、工具权限、工作区状态和消息传递。会话、工具注册和提示注入可以复用 DSH。运行时无需理解分诊、审批或任务办结的含义。

```mermaid
classDiagram
    direction TB
    class Runtime {
        <<interface>>
        install()
        openFree()
        openScoped()
        agentFor()
        workspaceFor()
    }
    class Session {
        sessionId
        scope
        profile
    }
    class WorkspaceState {
        main
        preview
    }
    class Application {
        <<application>>
    }
    Runtime --> Session : 管理
    Runtime ..> Application : 登记
    Session "1" *-- "1" WorkspaceState
```

### 内部结构

| 组成 | 责任 |
|---|---|
| Runtime | 直接创建漫游会话或按 Scope 建立和恢复主题会话。装配应用时检查工具与界面契约，执行时按调用者身份分派请求。 |
| AgentPort | 供 Agent 查询、打开界面、建议填写字段。 |
| WorkspacePort | 供工作区传递选中项、人工提交、二次确认。 |
| Session | 复用宿主会话身份与历史，保存可选 Scope、上下文、技能和工具策略。 |
| WorkspaceState | 保存一个主界面和一份编辑状态，可临时展示只读 View。纯文字回答保持当前界面。 |
| 宿主适配器 | 对接 DSH 的会话、工具、提示和工作区通信。负责认证、持久化和恢复。测试时替换为内存实现。 |

### 对外接口 · runtime.ts

**依赖能力的两类契约。** 装配时接收 Application，遍历每个 Capability，沿 Tool 访问 Resolver 和可选的 Surface，再从 Form 找到 Action 和 Executor。执行时读取 Binding 和 ActionOffer，构造 ReadContext 或 WriteContext。能力定义 ExecuteResult，运行时将它转换为面向工作区的 SubmissionResult。下面的节选展示兼容草稿路径的核心契约；迁移表单的绑定、适配器与生命周期接口见[Agentic Form 接入规范](agentic-form-spec.md)。

```ts
import type { Application, ActionOffer } from './application'

export type Scope = { type: string, id: string }
export type SessionRef = { sessionId: string, scope?: Scope }

export type SessionProfile = {
  context: Record<string, unknown>
  skills: readonly string[]
  tools: readonly string[]
}

export type ToolCall = {
  toolId: string
  args: Record<string, unknown>
}

export type ScopedSessionSpec = {
  scope: Scope
  title: string
  profile: SessionProfile
  entry?: ToolCall & { entryRef?: string }
}

export type Session = SessionRef & {
  profile: SessionProfile
  workspace: WorkspaceState
}

export type WorkspaceState = {
  main?: {
    toolId: string
    surfaceId: string
    generation: number
    draft: Record<string, unknown>
    draftVersion: number
    proposal?: { proposalId: string, payload: Record<string, unknown> }
    availableActions: readonly ActionOffer[]
    binding?: { targetRef: string, revision: string }
  }
  preview?: { surfaceId: string, data: unknown }
}

export interface Runtime {
  install(application: Application): void
  openFree(profile: SessionProfile): Promise<SessionRef>
  openScoped(spec: ScopedSessionSpec): Promise<SessionRef>
  agentFor(session: SessionRef): AgentPort
  workspaceFor(session: SessionRef): WorkspacePort
}

export interface AgentPort {
  invoke(call: ToolCall): Promise<ToolResult>
  propose(generation: number, draftVersion: number, patch: Record<string, unknown>): Promise<string>
}

export type ToolResult =
  | { state: 'answered', data: unknown }
  | { state: 'dispatched', commandId: string, surface: string, data: unknown }
  | { state: 'proposed', proposalId: string, surface: string, data: unknown }
  | { state: 'rejected', code: string, reason: string }

export type Submit = {
  generation: number
  draftVersion: number
  actionId: string
  fields: Record<string, unknown>
  submissionId: string
}

export type SubmissionResult =
  | { state: 'committed', data: unknown }
  | { state: 'pending', summary: string, confirmationId: string }
  | { state: 'conflict' | 'rejected', reason: string }

export interface WorkspacePort {
  select(surface: string, items: unknown[]): Promise<unknown>
  edit(stamp: { generation: number, draftVersion: number }, fields: Record<string, unknown>): Promise<unknown>
  settle(proposalId: string, outcome: 'accepted' | 'dismissed'): Promise<void>
  back(): Promise<void>
  submit(request: Submit): Promise<SubmissionResult>
  confirm(confirmationId: string): Promise<SubmissionResult>
}
```

Runtime 从宿主获取经认证的账户与工作区。AgentPort 和 WorkspacePort 由宿主按已认证会话分别提供，分派时重新校验身份。Agent 只能调用授权工具与提出字段修改建议。只有工作区中的用户操作可触发提交和二次确认。以上节选展示跨模块边界，导航回执、采用或忽略建议、编辑与撤销仍由运行时协议处理。

**上下文来源**　未迁移表单沿用 v4 草稿路径，在工具调用入队时记录工作区的表单实例和草稿版本。启用 `formEditing: 1` 的表单通过[编辑接口](form-conversation.md)的 `getValues()` 捕获当次读取或显式引用的完整授权 JSON，`form_propose()` 以该快照为依据，组件内尚未保存的输入也包含在内。ToolResult 中的 dispatched 只表示导航已派发，界面是否成功显示以导航回执为准。

### 会话的两种模式

- **漫游式**　`openFree` 创建无 Scope 的新会话。回到已有会话时按照宿主 sessionId 恢复。查询天气、修改个人设置均可使用普通能力。
- **主题式**　`openScoped` 使用宿主隔离域、账户、工作区及 `scope.type + scope.id` 定位默认会话。项目、文档和任务都可成为主题。并发进入同一主题时收敛到同一默认会话。

首次进入时应用 Profile 和初始入口。再次进入先恢复原会话（未迁移表单可恢复草稿），重读最新业务事实与权限，按新策略收窄工具，避免重复初始化覆盖草稿。入口改变或目标不符时停止复用旧表单。无读取权限时清除敏感展示，失效的任务入口不得自动退回普通办理。

### 工作区状态的边界

下面是兼容路径的运行时状态。v4 的可选能力 `formEditing: 1` 已按 [Agentic Form 接入规范](agentic-form-spec.md)和[编辑接口](form-conversation.md)实现：迁移表单自行管理输入，框架按绑定、快照和字段差异核对建议，宿主按需恢复输入，业务草稿由应用声明为 Action。绑定、适配器与生命周期状态由 [form-collab.ts](../../src/runtime/form-collab.ts)维护，不放入下图的兼容工作区字段。

1. **主界面**　同一时刻最多一个可编辑 Form。打开另一个主界面前，先处理未保存的修改。查询天气可以临时展示只读 View，关闭后回到原 Form。若未来需要多表单并行编辑，再评估独立实例模型。
2. **三个不同的版本**　`generation` 标识本次主界面挂载范围。切换主对象时更换，旧提案和旧确认失效。`draftVersion` 标识兼容路径的运行时草稿版本，保存草稿或采用建议时递增；迁移表单不依赖它，改用绑定和快照三值比较。浏览器中尚未保存的输入不会改变 `draftVersion`。`revision` 由业务端产生，写入时校验。单次导航另用 commandId 收取回执。
3. **数据保存**　类型仅列出关键状态。宿主可通过 KV 持久化主题索引、表单草稿和恢复主界面所需的受信入口参数，必要时重新解析展示数据。编辑状态与业务授权分开保存。回到会话不会自动恢复已失效的授权。
4. **界面反馈**　用户选中的项目作为下一轮对话的一次性引用。用户决定是否采用 Agent 的[修改建议（Proposal）](form-conversation.md)。兼容路径在采用时更新草稿，迁移表单只更新当前界面并保留无关输入；业务提交仍需单独操作。

## 04　应用契约模块

**职责**　声明业务入口、界面和操作。能力以 Tool 为入口，运行时沿引用关系发现其余定义。应用契约与具体业务能力在本模块内分开。运行时只依赖契约，具体实例由宿主注入。

```mermaid
classDiagram
    direction TB
    Application "1" *-- "1..*" Capability
    Capability "1" *-- "1..*" Tool
    Tool --> "1" Resolver
    Tool --> "0..1" Surface
    Surface <|-- View
    Surface <|-- Form
    Form --> "0..*" Action
    Action --> "1" Executor
    class Surface {
        <<abstract>>
    }
```

### 内部结构

| 类型 | 责任 |
|---|---|
| Application | 按应用组合能力，声明公共技能，由应用工厂注入共享服务。 |
| Capability | 按业务组织一组 Tool。 |
| Tool | 声明 ID、调用意图、解析器、可选界面，并决定返回给 Agent 的内容。 |
| Resolver | 声明输入输出契约并读取数据。可以返回常量、映射参数或调用只读服务。 |
| Surface | 约定渲染数据、组件标识与可选的引用能力。 |
| View | 展示数据，可筛选、浏览或加入对话。 |
| Form | 展示数据并收集输入，声明字段、可建议字段和支持的动作。 |
| Action | 声明用户操作，并从当前表单提取该动作所需的材料。 |
| Executor | 校验动作输入并请求业务办理，可返回待确认摘要或成功结果。 |

### Application

应用是安装单位，能力是业务分组。一个会话可同时使用多个应用的工具。例如，工单待办允许 `support` 的 `ticket_open` 和 `demo` 的天气预报，但不会因此获得文件浏览权限。应用 ID、能力 ID 和工具名分别在整个 Runtime 中唯一。注册冲突时保留原目录。

- **共享服务**　宿主为每个应用创建一份服务依赖，交给该应用的能力工厂。对接 RMB-EDL 时，可在服务端为客户与发票能力注入同一个 EDL 客户端。客户端按调用上下文的 `actorId` 获取和刷新用户凭据。Token 不写入应用清单、会话上下文、提示词或浏览器数据。当前示例使用内存工单服务。
- **公共技能**　生成提示词时，Runtime 根据宿主授权和会话工具白名单确定可用工具。只要应用有一个工具可用，就按注册顺序加入该应用的技能名，再与 `SessionProfile.skills` 合并去重。应用技能不增加工具权限。DSH 宿主负责实际加载技能内容，当前示例仅传递名称。
- **接入方式**　[清单](../../workspace/enabled.json)可以列出应用及其能力目录，也可以引用已安装的 npm 包。开发页和 DSH 共用[装配代码](../../workspace/compose.ts)。DSH 还可在 profile 里单独安装[应用插件](../../sdk/README.md)，通过基础插件登记 Application 和 Renderer。每个应用只选一个来源。独立宿主可直接构造应用。下面以假设的 EDL 服务和能力工厂说明依赖关系。

```ts
function createEdlApplication(services: EdlServices) {
  return defineApplication({
    id: 'rmb-edl', name: 'RMB EDL', skills: ['edl-common'],
    capabilities: [
      createCustomerCapability(services),
      createInvoiceCapability(services),
    ],
  })
}
```

### 关键类型 · application.ts

**不导入另外两个模块的类型。** Resolver 与 Executor 收到的上下文只含本次调用必需的信息。能力声明中不出现 Session、WorkspaceState、Task、TaskService 或 DSH 对象。以下类型描述服务端定义，浏览器通过 rendererId 查找组件，不能获得 Executor 引用。

```ts
export interface Schema<T> {
  parse(value: unknown): T
}
type Fields = Record<string, unknown>

export type ActionOffer = {
  actionId: string
  writable: readonly string[]
  requiresConfirmation?: boolean
}

export type Binding = {
  targetRef: string
  revision: string
  offers: readonly ActionOffer[]
}

export type ReadContext = {
  actorId: string
  entryRef?: string
}

export interface Resolver<I, D> {
  input: Schema<I>
  output: Schema<D>
  resolve(input: I, ctx: ReadContext): Promise<{
    data: D
    binding?: Binding
  }>
}

export interface Application {
  id: string
  name: string
  description?: string
  skills?: readonly string[]
  capabilities: readonly Capability[]
}

export interface Capability {
  id: string
  tools: readonly Tool[]
}

// 只引用已有 Tool 的 ID 与输入契约，无需另建对象。
export type ToolRef<I> = {
  readonly id: string
  readonly resolver: Pick<Resolver<I, unknown>, 'input'>
}

export interface Tool<I = unknown, D = unknown> {
  id: string
  description: string
  resolver: Resolver<I, D>
  surface?: Surface<D>
  toAgent(data: D): unknown
}

export interface SurfaceBase<D> {
  id: string
  title: string
  dataSchema: Schema<D>
  selection?: { noun: string, max: number }
  rendererId?: string
  renderer?:
    | { type: 'custom', id: string }
    | { type: 'openui' }
  placement?: 'conversation' | 'workspace'
  filters?: Readonly<Record<string, {
    label: string
    options: readonly { label: string, value: string | number }[]
  }>>
  rowLinks?: readonly {
    id: string
    label: string
    source: string
    targetTool: string
    argsFromRow: Readonly<Record<string, string>>
  }[]
}

export type Surface<D> = View<D> | Form<D>
export interface View<D> extends SurfaceBase<D> {
  kind: 'view'
}
export interface Form<D> extends SurfaceBase<D> {
  kind: 'form'
  fields: Schema<Fields>
  agentFields: readonly string[]
  actions: readonly Action[]
}

export interface Action<I = unknown, O = unknown> {
  id: string
  label: string
  inputFrom(fields: Fields): I
  executor: Executor<I, O>
}

export type WriteContext = {
  actorId: string
  targetRef: string
  actionId: string
  expectedRevision: string
  submissionId: string
  credential?: string
}

export type ExecuteResult<O> =
  | { state: 'committed', data: O }
  | { state: 'pending', summary: string, credential: string }
  | { state: 'conflict' | 'rejected', reason: string }

export interface Executor<I, O> {
  input: Schema<I>
  output: Schema<O>
  execute(input: I, ctx: WriteContext): Promise<ExecuteResult<O>>
}
```

### 运行时怎样消费能力类型

1. **装配**　沿 `Application.capabilities` 和 `Capability.tools` 展开引用。Tool 名称唯一，同一 Surface 可被多个 Tool 引用。重复引用同一定义可复用，ID 相同而定义冲突则拒绝安装。对有界面的 Tool 检查数据契约和组件。浏览器只装配渲染组件及其数据契约。
2. **打开**　根据已授权的 Tool 查找 Resolver，校验输入与返回的 data。运行时用 `toAgent(data)` 取得模型可见结果，按需附加派发状态。界面只接收已核验的展示数据及允许显示的操作。无 Surface 的 Tool 只返回结果，保持工作区原样。
3. **建议**　Form 的全部字段、允许 Agent 建议的字段、各个 Action 的完整输入各有用途。按本次权限限制建议字段。无业务动作的本地 Form 也可独立配置建议字段。
4. **提交**　可用动作取 Form 声明、业务端 offers、当前用户和会话权限的交集。按所选 Action 筛出可写字段，用 inputFrom 提取材料，校验 Executor.input。缺少业务绑定或当前授权时关闭业务写入口。服务端最终核验身份、目标、动作、版本和材料。
5. **确认和回执**　需要确认时，运行时保存后端 credential，绑定原会话、主界面、动作、材料和版本，向用户只发摘要和一次性句柄。确认时继续同一次提交。业务端按提交标识处理重复请求。只有 committed 才表示业务写入成功。工作区收到结果后刷新数据，刷新失败时不能重复写入。

**跨模块只传最小上下文。** ReadContext 与 WriteContext 由应用契约定义，Runtime 按已认证身份构造。entryRef 由可信入口提供，只用于这次业务读取。targetRef 由业务端在读取后返回，绑定具体操作目标和授权来源。二者都只是服务端的定位依据，业务端始终核验权限。临时查询天气不会得到分诊入口的引用。

## 05　贯穿示例

### 同一张工单 Form 的两种入口

| 项目 | 直接打开工单 | 从待办进入 |
|---|---|---|
| 会话 | 现有自由会话 | 分诊任务的主题会话 |
| Tool | `ticket_open` | `ticket_open` |
| Surface | `ticket.detail` | `ticket.detail` |
| 读取依据 | 工单号和当前用户 | 业务端另行核验任务入口引用 |
| 业务端可办动作 | 保存备注 | 保存备注、提交分诊 |
| 成功后 | 刷新工单 | 刷新工单，并由任务驱动确认是否办结 |

两条路径复用相同定义，**权限来自本次可信读取**。直接入口不会因为使用了同一个组件就获得分诊权限。

### 用具体 Tool 声明任务入口

这份映射可以与工单能力放在同一目录的 `tasks.ts` 中，由宿主按需装配。下面用 declare 表示能力已经导出的工具。

```ts
import type { TaskDetail, TaskRoute } from './task-driver'
import type { ScopedSessionSpec } from './runtime'
import type { Tool } from './application'

type TicketInput = { ticketId?: string }
declare const TicketTools: { open: Tool<TicketInput> }

export const triageRoute: TaskRoute<TicketInput> = {
  taskType: 'ticket.triage',
  tool: TicketTools.open,
  mapInput: () => ({}),
  getProfile: task => ({
    context: { title: task.title },
    skills: ['ticket-diagnosis'],
    tools: [TicketTools.open.id, 'greet_ui_weather_forecast']
  })
}

// TaskDriver.openTask 在核对待办和匹配路由后构造配置。
export function sessionSpec<I extends Record<string, unknown>>(
  task: TaskDetail, route: TaskRoute<I>
): ScopedSessionSpec {
  return {
    scope: { type: task.type, id: task.id },
    title: task.title,
    profile: route.getProfile(task),
    entry: {
      toolId: route.tool.id,
      args: route.mapInput(task),
      entryRef: task.entryRef
    }
  }
}
```

`TicketTools.open.id` 为 `ticket_open`。直接入口接收工单号。待办入口由业务端通过受信的 `entryRef` 定位工单，所以示例允许空参数。两者都缺少时拒绝读取。两者同时出现时核对目标一致。模型参数不能设置或覆盖 entryRef。

### 从选中待办到继续下一项

```mermaid
sequenceDiagram
  participant T as 任务驱动
  participant R as 运行时
  participant P as 能力
  participant B as 业务端
  T->>B: 重读待办
  B-->>T: 入口引用
  T->>T: 按类型选 Tool
  T->>R: openScoped
  R->>R: 新建或恢复
  R->>P: 调用 Tool
  P->>B: 读取工单
  B-->>P: 事实与授权
  P-->>R: 数据与绑定
  R->>R: 显示 Form
  Note over R,P: 用户选择动作并提交
  R->>P: 调用 Executor
  P->>B: 校验并写入
  B-->>P: 成功
  P-->>R: committed
  Note over T,R: 宿主请求复核
  T->>B: 重读状态
  B-->>T: 仍待办或已办结
  opt 已办结且仍在连续办理
    T->>B: 查询最新待办
  end
```

图中省略了工作区与宿主。只有在连续办理模式下，宿主才根据工作区返回的 committed 结果请求任务驱动重读状态。若返回 pending，运行时等待人工确认。

## 06　边界验收

| 检查 | 预期结果 |
|---|---|
| 完全移除任务驱动 | 工单可直接打开、代填、人工保存备注。无任务清单、任务存储或任务执行依赖。 |
| 切换任务 A、B 后返回 A | 分别恢复各自的 DSH 会话、草稿与最新授权。 |
| 处理 A 时查天气 | 临时 View 关闭后原 Form 和草稿仍在。天气工具拿不到工单绑定。 |
| 点击列表或从对话连续办理 | 同一任务命中同一默认会话。保存备注后停留，业务端判定办结后再前进。 |
| 旧建议、旧确认、重复提交 | 过期主界面或业务版本被拒绝，重复提交不会重复写入。 |
| 替换业务后端 | 只需实现待办查询与业务读写适配器，应用契约和运行时无须理解 EDL。 |

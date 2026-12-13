# Agentic UI 业务能力与可选任务驱动

> 历史设计，保留原有示例供对照。当前实现请阅读[三模块设计](modules.md)和[v4 运行说明](../../README.md)。

2026-12-13 · 设计提案 · [当前 v3 协议](../../README.md) · [独立样例](examples/)

**会话可以包含多次独立交互。每次交互可以使用一项业务能力，只有从待办进入时才需要任务驱动。** 插件声明可以提供什么，业务服务决定本次允许做什么，用户决定是否提交。任务驱动负责组织待办、办理人和进度。

## 1. 同一会话可以自由切换内容

用户正在处理一张工单。右侧会话可以讨论处理思路、查询文档、发起操作。左侧工作区可以保留表单、展示资料或切回原工单。每条消息是否需要界面、每个界面是否需要任务，都独立决定。

| 用户的意图 | 界面响应 | 需要任务服务吗 |
| --- | --- | --- |
| 「先解释一下这段错误」 | 在会话中回答，工作区保持原样 | 无需 |
| 「查一下打印机驱动文档」 | 显示检索结果，允许引用一条资料 | 无需 |
| 「打开 T-1001，补一条已检查网络的备注」 | 工单详情和备注表单。Agent 可起草，人点击保存 | 无需 |
| 「打开我的下一条分诊待办」 | 从待办解析到 T-1001，复用工单详情，显示分诊表单 | 需要 |
| 「查一下明天的天气」 | 按会话策略返回文字或天气卡片。分诊草稿仍属于原交互 | 无需 |

**两条独立的设计轴**　View、Form、Action 描述交互方式。用户直接发起、Agent 推荐、待办引导描述进入方式。表单、草稿、确认和业务写入都可以独立于待办存在。反过来，待办也可以只要求阅读资料。

## 2. 核心围绕交互，任务驱动作为扩展

| 层 | 承担的职责 | 可以单独验证的例子 |
| --- | --- | --- |
| 会话与界面 | 会话隔离、工具授权、定位交互、导航与回执、选中和引用 | 天气视图和文件引用 |
| 业务能力 | 插件提供 View、Form、可识别的 Action、可建议字段。运行时管理提案、人工提交和必要的确认 | 没有任务系统也能给工单添加备注 |
| 可选的任务驱动 | 发现待办、核对归属、解析目标、选择能力、限制动作、跟踪办结与下一项 | 从本人待办进入工单分诊 |

### UML 类图

```mermaid
classDiagram
    direction LR
    class Session
    class Interaction {
        interactionId
        capabilityId
    }
    class Plugin
    class Capability {
        id
        views
        forms
        actions
        agentFields
    }
    class BusinessPort {
        <<interface>>
        read()
        execute(request)
    }
    class DirectAccess
    class TaskDriver {
        taskId
        taskType
    }
    class TaskService {
        list()
        detail(taskId)
        execute(request)
    }
    Session "1" o-- "0..*" Interaction
    Plugin "1" *-- "1..*" Capability
    Interaction --> Capability : 使用
    Interaction --> "0..1" BusinessPort : 按需调用
    BusinessPort <|.. DirectAccess
    BusinessPort <|.. TaskDriver
    TaskDriver --> TaskService : 可选任务扩展
```

- **Session** 记录会话身份和权限。纯文本问答可以不创建任何界面交互。会话中同时存在多个交互时，当前显示的视图只决定焦点。
- **Interaction** 表示一次具体的能力使用。例如为 T-1001 补备注和为同一工单分诊，各有自己的草稿、确认和授权范围。宿主在服务端保存交互归属与调用入口，客户端只能引用自己的交互。
- **Capability** 是插件提供的业务能力。按能力 ID 找到已注册的界面，按当前授权选择可用动作。定义中没有 `taskId`、`taskType` 或状态机。一个动作可由服务端组合多个内部命令。
- **TaskDriver** 是可选适配层。`任务类型 → 能力 ID` 的映射、任务归属和任务生命周期都留在这一层。可以移除整个任务扩展，普通查询、表单和直接办理仍能运行。

任务扩展依赖通用交互接口。核心不导入任务服务。业务端可以用 EDL 的 Case、状态机、流程，也可以用普通代码计算动作。界面不解析这些定义，也不根据状态名猜按钮。

## 3. 业务端只需支持本次交互

只读页面沿用已有 `defineView.resolve` 即可，本地筛选表单也无需业务服务。对需要读取和办理的业务，宿主按已认证身份和已校验目标取得一个 [BusinessPort](examples/business-port.ts)。它的作用域固定在服务端，用户输入和模型参数不能改变办理身份或切换入口。

```ts
interface BusinessPort {
  read(): Promise<Snapshot>
  execute?(request: Submission): Promise<ExecuteResult>
}

type Snapshot = {
  facts: Record<string, unknown>
  revision: string
  actions: { action: string, label?: string, writable: string[], requiresConfirmation?: boolean }[]
}

type Submission = {
  action: string
  input: Record<string, unknown>
  expectedRevision: string
  credential?: string
}
```

`read` 返回当前可见事实和允许发起的动作。`execute` 可省略，此时交互只读。业务提交由工作区中的用户操作触发。版本和确认凭据都绑定本次授权范围。服务端在写入时重新检查身份、目标、权限、输入和版本。

### 同一能力，两个入口

| 项目 | 会话直接打开 | 通过待办打开 |
| --- | --- | --- |
| 插件能力与视图 | `ticket.detail` / `TicketView` | `ticket.detail` / `TicketView` |
| 入口解析 | 用工单号按本人权限读取 | 由任务驱动核对 `triage:T-1001` 的归属和目标 |
| 可用动作 | `addNote` | `triage` |
| 表单 | `note` | `decision`、`note` |
| Agent 可建议 | `note` | `note`，结论由人选择 |
| 用户提交后 | 增加备注，刷新工单 | 核对摘要，确认后办结，任务驱动刷新待办 |

上表是示例授权。实际范围由业务端每次返回。即便两个入口显示同一对象，也不能合并两份权限。任务过期后，旧分诊交互立即停止办理，不能自动改走直接入口。重新打开工单须按直接入口独立授权。

### 可运行的设计样例

```ts
// 普通路径只需要这个模块
import { mockTicket } from './examples/business-port.ts'

const direct = mockTicket()
const snapshot = await direct.read()
// 仅在用户点击保存时调用
async function save() {
  if (!direct.execute) throw new Error('read-only')
  return direct.execute({
    action: 'addNote', input: { note: '已检查网络' },
    expectedRevision: snapshot.revision
  })
}
```

可选任务层保留 [TaskService](examples/task-service.ts) 的三个方法。`list` 用于发现待办，`detail` 提供本次任务的事实和可用动作，`execute` 在办理时核对任务。`triageDriver` 将后两项适配为同一个 `BusinessPort`，并在服务端补入由可信绑定取得的任务标识。普通路径不会调用这些方法。

```ts
// 仅在安装任务扩展时使用
import { mockTickets } from './examples/mock-tickets.ts'
import { triageDriver } from './examples/task-service.ts'

const { service } = mockTickets()
const [selected] = await service.list()  // 样例只有一项，实际由用户选择
const work = triageDriver(service, selected.id)
const snapshot = await work.read()     // 交给同一个 TicketView
```

在仓库根目录运行 `node --test design/agentic-ui/examples/*.test.ts`。两个 mock 使用相同的示例工单号，各自保存内存数据，用于检验接口与权限隔离。它们没有共享数据库、真实鉴权或工作台界面。[交互测试](examples/business-port.test.ts)用一个普通函数模拟视图映射，[分诊测试](examples/mock-tickets.test.ts)覆盖确认、字段权限变化与过期拒绝。

## 4. 从一句话到确定性 UI

模型可以建议能力和参数。宿主先核对会话策略与插件登记，必要时让用户选择对象。入口确定后，运行时只用当前交互的快照、登记与权限决定界面。相同的有效调用、快照、插件版本和策略应得到相同的界面与操作范围。自然语言本身可能有多种理解。

### UML 顺序图

```mermaid
sequenceDiagram
    actor U as 用户
    participant S as 会话与 Agent
    participant H as 交互运行时
    participant W as 工作区
    participant B as 业务服务
    participant T as 任务扩展
    U->>S: 给 T-1001 补一条已检查网络的备注
    S->>H: 请求打开工单并建议 note
    H->>B: 按本人权限直接读取 T-1001
    B-->>H: 事实、addNote、可写字段和版本
    H-->>W: 打开 TicketView，显示备注提案
    W-->>H: 挂载成功后回执
    U->>W: 核对并保存
    W->>H: 提交本次交互的材料与版本
    H->>B: 执行 addNote
    B-->>H: 保存结果
    H-->>W: 刷新工单
    opt 用户随后进入分诊待办
        U->>W: 选择我的分诊任务
        W->>T: 读取已选任务
        T->>B: 核对任务归属、目标和动作
        B-->>T: 当前可办理 triage
        T->>H: 新交互，复用工单能力
        H-->>W: 同一 TicketView，显示分诊表单
        U->>S: 顺便查一下天气
        S->>H: 请求天气视图
        H-->>W: 独立打开天气，保留分诊草稿
        U->>W: 返回分诊，选择结论并提交
        W->>H: 提交原分诊交互
        H->>T: 通过原任务入口申请确认摘要
        T-->>H: 摘要与凭据
        H-->>W: 摘要和一次性句柄
        U->>W: 确认
        W->>H: 交回句柄
        H->>T: 按原任务、版本与材料办理
        T-->>H: 办理结果并刷新待办
        H-->>W: 更新分诊表单
    end
```

### 围栏如何生效

1. **动作**取业务端实际提供、插件支持和会话允许的交集。无执行器时关闭写操作。**可写字段**再与表单 schema 和会话字段权限求交集。**Agent 可建议字段**还要与插件的 `agentFields` 求交集。缺少人工必填字段时允许打开表单，暂不能提交。
2. **隔离**按账号、会话、交互实例校验每个提案、确认和回执。导航命令 ID 只用于单次挂载回执。切换焦点不改变提交目标。指代不清时先澄清。没有关联的消息不附带工单材料。
3. **办理**由人点击触发。采用草稿、切换视图、把内容加入对话都不写业务数据。需要额外确认时，首次执行仅生成摘要和凭据。宿主向工作区发一次性句柄，用户确认后按原交互、原材料、原版本再执行。Agent 没有业务写工具。
4. **变更**后重读。即使状态仍是 `open`，收回 `note` 编辑权也会改变版本并使旧确认失效。服务端拒绝未授权动作、越权字段和过期请求。无读取权限时清除本次事实与操作。只在任务路径上附加待办刷新。

## 5. 实施与验收

这里区分设计目标与现有 v3。当前 [createAgenticUI](../../src/runtime.ts) 只支持无草稿的页面视图。[createAgenticHost](../../src/host.ts) 增加了对象和任务入口、提案与确认，现有 [confirm](../../src/workflow/confirmations.ts) 要求绑定任务。**直接办理已在独立 mock 验证，正式宿主尚未支持。**

| 顺序 | 交付内容 | 验收重点 |
| --- | --- | --- |
| 01　独立交互样例 | 直接入口、任务适配、同一视图映射 | 已有测试覆盖两条路径和权限隔离。完全不创建任务服务也能保存备注 |
| 02　先打通无任务交互 | 在测试宿主提取交互实例、表单、提案和人工提交 | 没有任务列表、任务绑定或任务存储也能打开、代填、编辑、取消、提交。Agent 不能执行写入 |
| 03　工作区与 DSH | 在开发页和原生会话中使用同一工单组件 | 文本回答不抢焦点。切换天气后可返回原草稿。另一个会话看不到原材料和摘要 |
| 04　叠加任务驱动 | 接入待办列表、任务到能力的映射、任务校验与刷新 | 同一组件办理分诊。撤权和任务过期不能绕行。移除任务扩展后步骤 02、03 继续通过 |

迁移时保留 v3 的任务绑定校验，另行定义交互的创建、过期和提交。避免通过允许空 `taskId` 放宽旧确认接口。浏览器协议增加交互标识、版本、动作和字段信息时同步升级握手与测试。现有 [Tickets 夹具](../../test/fixtures/tickets/)继续做 v3 回归。

**DSL 规划**　沿用 [TypeScript 视图 DSL](../../src/dsl.ts)。先以普通代码实现同一能力的两种进入方式，再提取可复用的能力标识、View、Form、动作和代填字段声明。任务类型匹配与待办规则只属于可选扩展。

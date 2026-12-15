# Agentic UI

一个允许 Agent 在确定性业务边界内，通过自然语言与结构化交互协同完成业务任务的框架。

[三模块设计与 UML](design/agentic-ui/modules.md) · [天气与工单示例](design/agentic-ui/capability-examples.md) · [端到端用例](test/capability-walkthrough.test.ts) · [插件示例](examples/dsh-tickets/)

## 本地运行

需要 Node.js ≥ 22.18 和 pnpm。服务端直接运行 TypeScript。浏览器组件由 esbuild 打包。

```sh
pnpm install
npm run typecheck
npm test
npm run demo
```

`npm test` 包含[天气与工单端到端用例](test/capability-walkthrough.test.ts)。它用固定天气数据和内存工单，在本机临时端口模拟浏览器连接，依次验证天气查询、读取表单值、采用建议、保存备注和待办分诊，结束后自动关闭服务。单独运行使用 `node --test test/capability-walkthrough.test.ts`。

`examples/` 只保留面向第三方开发者的 [DSH 工单回访插件](examples/dsh-tickets/)。

运行 `npm run demo` 后打开[开发页](http://127.0.0.1:7802/ui/)。开发页以按钮模拟模型选择工具，实际使用相同的能力、运行时和 HTTP 协议。可按以下顺序验证。

1. 点击「查看工单 T-1001」，填写备注并点击「保存备注」。直接打开只有保存备注权限。
2. 点击待办「发票抬头需要修改」。同一张表单保留刚才的备注，并展示分诊动作。填写「待核实」并选择「退回」，无需先保存草稿。
3. 点击「发送消息并捕获表单」，在工具下拉选择 `form_propose`，把 `changes` 设为 `{"note":"请核对新抬头"}` 并运行。建议会展示原值、当前值和建议值；采用只更新备注，保留未提交的分诊选择，忽略不改字段。也可先点「引用当前表单」再模拟下一轮，由消息进入时读取当时值。
4. 在工单中查询天气，点击「返回表单」后检查输入仍在；需要时点「引用当前表单」把当前快照带入下一条消息。
5. 点击「依次办理」，保存备注后留在当前待办。选择分诊结果、提交并确认，业务端认定办结后才会转到下一条。

迁移后的表单由组件直接管理当前输入，采用或忽略建议不会重建编辑器。保存备注只写入备注，分诊仍需单独提交并确认。主题会话恢复时先核对业务版本；迁移表单不恢复旧草稿。开发页刷新后创建新的漫游会话。演示工单与会话索引保存在内存，服务重启后重置。

交互视图会同时展示工单 OpenUI 查询、天气预报和行情快照。改卡片筛选只调用当前业务 Resolver，点击工单行才通过 `ticket_open` 打开左侧 Form。展开工具过程不会复制卡片，仅文字会话保留原生回答。

## 从哪里读代码

```mermaid
classDiagram
  direction LR
  TaskDriver ..> Runtime : openScoped
  TaskDriver ..> ToolRef : 任务类型映射
  Runtime ..> Application : install
  Application *-- Capability
  Runtime *-- Session
  Session *-- WorkspaceState
  Capability *-- Tool
  Tool ..|> ToolRef
  Tool *-- Resolver
  Tool --> "0..1" Surface
  Surface <|-- View
  Surface <|-- Form
  Form *-- "0..*" Action
  Action *-- Executor
```

| 入口 | 职责 |
|---|---|
| [应用契约](src/application.ts) | Application 组合 Capability 并声明公共技能。Capability 按业务组织 Tool。Resolver 定义输入和显示数据，`toAgent` 单独投影模型可见数据。Form 的每个 Action 拥有独立的输入校验及 Executor。 |
| [运行时](src/runtime.ts) | 安装应用，按会话分派，分别提供 `agentFor` 和 `workspaceFor`。从[目录](src/runtime/catalog.ts)生成模型工具清单和渲染器索引。 |
| [会话](src/runtime/sessions.ts) | `openFree` 新建漫游会话。`openScoped` 以命名空间、工作区、账户和 Scope 定位默认会话，重新核实入口与授权。宿主可以接入 KV 保存主题索引和草稿。 |
| [工作区](src/runtime/workspace.ts) | 一条会话保持一个主界面。临时 View 可返回表单，文字查询不切换页面。[提交处理](src/runtime/forms.ts)校验动作、材料、版本及一次性确认。 |
| [任务驱动](src/task-driver.ts) | 可选。通过 TaskService 读取待办，按 TaskRoute 找到 Tool，交给 `openScoped`。直接打开工单无需启动任务驱动。 |
| [宿主装配](workspace/compose.ts) | 连接能力和[模拟业务端](workspace/mock-tickets.ts)。[待办导航](workspace/tasks.ts)由宿主按需挂载。接入其他后端实现 TicketService 和 TaskService 即可。 |

### 接入应用和能力

[应用清单](workspace/enabled.json) 中的 `demo` 组合问候、天气、行情、文件四种能力，`support` 组合 [OpenUI 工单查询](capabilities/ticket-query/) 和 [工单办理](capabilities/tickets/)。一个会话可以同时使用两个应用的工具。详见[应用装配和权限](design/agentic-ui/modules.md#application)。

从旧接口迁移时，把 `Plugin` 和 `definePlugin` 改为 `Capability` 和 `defineCapability`，从 `agentic-ui/application` 或包根导入。将原 `plugins` 数组放到应用的 `capabilities` 中，通过 `createRuntime({ ...options, applications: [app] })` 或挂载前的 `runtime.install(app)` 登记应用。DSH 仍用原来的插件安装命令。

1. 在 `capabilities/<id>/schema.ts` 定义界面数据契约，在 `capability.ts` 默认导出能力或工厂。使用 `defineCapability`、`defineTool` 和 `defineAction`。Tool ID 直接作为模型工具名。
2. 若有界面，在同目录 `client.tsx` 用 `defineRenderer` 声明组件和共享数据契约。浏览器只加载客户端和共享契约。参考 [Hello](capabilities/hello-world/capability.ts)、[天气](capabilities/weather/capability.ts)、[工单](capabilities/tickets/capability.ts)。
3. 在 [enabled.json](workspace/enabled.json) 的目标应用中把目录 ID 加入 `capabilities`。`npm run build` 会校验重复 ID、组件归属、输入示例及两端数据契约。服务端依赖由 [catalog.ts](workspace/catalog.ts) 与组合根注入。
4. 独立接入时可调用 [verifyInvariants](src/invariants.ts) 验证工具、显示目标和建议边界。它会在指定测试会话打开页面和忽略建议，业务提交与确认另有[端到端测试](test/tickets.e2e.test.ts)。

### OpenUI View 与定制 View

OpenUI 去掉的是每个需求各自的页面实现，不是业务声明。能力仍需定义 Resolver、数据 Schema、允许筛选的字段、行入口和回答提示词。模型程序只能在这些声明内组合官方组件、字段与顺序。Runtime 负责授权、首屏快照、合法重查和行对象校验，构建器负责按需接入一次共享 Renderer。

旧定制 View 由开发者用 React 固定组件树与交互。OpenUI View 让模型在已注册的数据和组件范围内生成布局，并使用共享运行时管理筛选和导航。两者都保留确定性业务边界。独立查看、固化交互或需要专用复杂组件时仍可使用定制 View，会话内可变布局使用 OpenUI。

### 在其他项目开发插件

在 Codex 中使用 [Agentic UI 插件开发 Skill](skills/agentic-ui-plugin-development/SKILL.md)。根目录安装依赖后执行 `npm run pack:skill`，把 `dist/agentic-ui-plugin-development.zip` 解压到 `~/.codex/skills/`。分发包内含 SDK 和创建脚本，在其他项目中也能独立运行。新会话中可以这样调用。

> 使用 $agentic-ui-plugin-development，把当前项目的订单服务接到 Agentic UI。支持按编号查询、打开详情和确认后填写备注，打包成可供 DSH 加载的插件。

一个 npm 包对应一个 Application，可包含多个 Capability。业务项目用 [SDK](sdk/README.md) 编写应用工厂和 React 组件。构建后，同一份 `.tgz` 可以交给开发页，也可以通过 `dsh plugin add` 装入有工作台的 DSH profile。

```sh
pnpm install
pnpm --dir examples/dsh-tickets install
npm run pack:example
```

产物在 `dist/` 下，包括 SDK 和[工单回访应用](examples/dsh-tickets/)。[独立开发和安装步骤](sdk/README.md)包含两种加载方式、开发时的目录链接和表单验收方法。

## 从一句话到提交

```mermaid
sequenceDiagram
  actor U as 用户
  participant A as DSH Agent
  participant R as Runtime
  participant P as Tool / Action
  participant B as 业务端
  participant W as 工作区
  U->>A: 查看工单 T-1001
  A->>R: invoke(ticket_open, args)
  R->>P: Resolver 校验输入并读取
  P->>B: 身份、工单号或受信入口
  B-->>P: 事实、版本和可用动作
  P-->>R: data 与 binding
  R-->>A: toAgent(data) 和派发状态
  R-->>W: navigate 与可展示数据
  W-->>R: 挂载回执
  opt 助手建议（迁移表单）
    A->>R: form_get_values / form_propose(changes)
    R-->>W: 定向 read / validate
    W-->>R: 当前授权值与校验结果
    R-->>W: proposal（原值、当前值、建议值）
    U->>W: 采用或忽略
    W->>R: forms/apply 或 forms/dismiss
    R-->>W: applied / unchanged / conflict / stale / rejected
  end
  U->>W: 选择动作并提交
  W->>R: submit
  R->>P: 重读授权并校验动作材料
  P->>B: execute
  opt 需要二次确认
    B-->>R: 摘要与凭据
    R-->>W: 摘要与一次性句柄
    U->>W: 确认
    W->>R: confirm
    R->>P: 原提交与服务端凭据
    P->>B: execute
  end
  B-->>R: committed
  R-->>W: 刷新工作区
```

`dispatched` 只说明发出了导航指令。渲染回执说明界面是否成功挂载。只有业务端返回 `committed` 才代表写入成功。业务端最终核验用户、对象、版本、动作和材料，并按提交 ID 幂等处理。

## HTTP 协议 v4

默认前缀为 `/agentic`，由[协议常量](src/protocol.ts)和[HTTP 适配器](src/runtime/transport.ts)定义。可通过 `x-agentic-protocol: 4` 或 `?protocol=4` 声明版本，版本不匹配返回 409。除握手外，GET 查询串或 POST JSON 必须携带 `sessionId`。宿主先做 HTTP 认证并检查会话归属。支持表单协作的宿主在 `/status` 返回 `capabilities.formEditing: 1`；迁移表单走 `/forms/*`，未迁移表单继续使用旧路由。

| 方法和路径 | 用途 |
|---|---|
| GET `/status`、`/surfaces` | 握手（含可选 `formEditing` 能力）、列出授权界面 |
| GET `/events`、`/workspace` | 先订阅 SSE，再取当前快照和待发引用，重连时不用重放旧命令 |
| POST `/navigate/ack` | 传 `commandId`、`status`，同会话同结果可重复回报 |
| POST `/openui/open` | 以 Tool 业务参数和本轮 `callId` 读取同一份授权展示快照 |
| POST `/openui/query` | 对已声明筛选字段重查同一 Tool，拒绝跨工具、非法选项与未声明字段 |
| POST `/openui/row` | 只接受快照中的行标识和已声明入口，按目标 Tool 权限打开工作区 |
| POST `/selection` | 传 `surface` 和 `items`。待发引用随下一轮提示消费，空列表清除 |
| POST `/forms/bind`、`/forms/unbind` | 绑定当前表单实例与页面连接，或释放绑定 |
| POST `/forms/capture`、`/forms/reference` | 捕获发送时快照（可带 `contextRef`），或登记仅供下一条消息使用的一次性显式引用 |
| POST `/forms/response` | 浏览器按 `requestId` 回传定向读取、校验或采用结果 |
| POST `/forms/apply`、`/forms/dismiss` | 采用已确认建议或忽略建议；采用按 `requestId` 幂等并保留无关输入 |
| POST `/edit`、`/discard` | 旧路径：未迁移表单携带 `generation` 和 `draftVersion`，保存草稿时加 `fields` |
| POST `/proposals/settle` | 旧路径：未迁移表单传 `proposalId` 和 `outcome`，取值 `accepted` 或 `dismissed` |
| POST `/submit` | 传双版本、`actionId`、`fields`、`submissionId`。结果为 committed、pending、conflict 或 rejected |
| POST `/confirm` | 传 `confirmationId`。业务凭据由服务端保管，编辑、换页、过期和撤权会使原确认失效 |
| POST `/back` | 从预览返回主表单 |

工作区版本用于拒绝迟到的编辑和建议。业务版本 `revision` 在绑定中传递，和 `entryRef`、`targetRef`、确认凭据一起留在服务端。宿主的 `/agentic-tasks` 只负责待办列表、选择和连续办理。开发页的 `/dev/*` 仅用于模拟工具调用和查看提示词。

## DSH 工作台

`npm run demo:dsh` 使用本地 `agentic-ui` profile。先通过启动时终端显示的完整地址完成本机认证，然后在同一浏览器打开[工作台](http://127.0.0.1:3083/?agentic=1)。认证链接请勿分享。

工作台默认使用生产布局，只保留工作区标题、当前业务视图和选中提示。需要演示会话切换、待办或连接日志时，打开 `?agentic=1&layout=debug`。两种布局的可见项集中在 [`layout.ts`](workspace/dsh/src/client/layout.ts)，可按宿主需要调整，不影响业务视图本身。

**首次安装**　在具备 DSH CLI 的环境执行以下命令。已有 profile 时跳过初始化和链接步骤。

```sh
pnpm install
pnpm --dir workspace/dsh install
dsh --profile agentic-ui --from-default-profile web --dump-config > /dev/null
dsh plugin --profile agentic-ui add "link:$PWD/workspace/dsh"
npm --prefix workspace/dsh run build
npm run demo:dsh
```

- [服务端](workspace/dsh/index.js)在 DSH 完成认证后为当前演示操作员登记会话。普通 DSH 会话保留原工具。文字模式只安装查询工具。图形模式可在对话中要求「依次处理当前待办」，由宿主导航工具 `open_pending_tasks` 唤起首项。
- [客户端](workspace/dsh/src/client/index.tsx)左侧展示工作区，右侧保留 DSH 原生会话。调试布局中点击待办会同时切换两侧，点击「A · 交互视图」可回到漫游会话。
- 迁移后的工单表单提供「引用当前表单」。DSH 0.2.0-rc.2 的原生发送没有入队前异步读取钩子，普通消息不会自动附带表单快照；点击后，下一条进入模型步骤的用户消息会读取当时的授权值。普通消息、取消和中断都会清理引用，模型通过 `form_get_values` 主动重读，并用 `form_propose` 提交建议。
- 模型使用 DSH 保存的默认 `DEEPSEEK_API_KEY`。DSH 插件不读取或保存密钥。调用模型会消耗该账号额度。
- 当前示例是单操作员内存环境。会话上下文、应用与会话的技能名会进入提示词，工具按白名单注册。生产宿主需落实账户和工作区隔离、会话索引持久化、真实技能加载及业务授权。DSH 自有历史由 DSH 管理。

## 其他示例

- [天气](capabilities/weather/)默认查询 Open-Meteo。上海使用固定坐标，其他城市先请求地理编码。离线可用 `AGENTICUI_WEATHER_SOURCE=fixture npm run demo` 查看上海样例。图形模式和文字模式共用 Resolver。
- [行情](capabilities/quotes/)按 `symbols` 读取腾讯行情快照，区分未识别、无数据和超过上限的标的。网络失败时返回错误。测试使用离线样本。
- [文件](capabilities/files/)只读取项目根内的目录信息。使用 `path` 和 `ext` 过滤，每次最多引用 20 项，加入对话后可预览或移除。
- [OpenUI 工单查询](capabilities/ticket-query/)通过 `tickets_query` 在交互会话的最终回答中显示卡片。改筛选只重查数据，点击行通过 [工单办理](capabilities/tickets/) 的 `ticket_open` 打开表单。两个能力可按需单独启用。

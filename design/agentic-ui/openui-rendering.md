# Agentic UI 的通用 OpenUI 渲染设计

2026-12-14 · 已实施 · [实施计划与验收](openui-rendering-plan.md) · [现行三模块设计](modules.md) · [设计索引](README.md)

**Agent 从当前会话允许的工具中选择业务工具，Agentic UI 按该工具注册的声明决定如何展示结果。** 只有声明使用 OpenUI 的工具才进入生成式渲染。模型在允许的组件和数据范围内决定布局。DSH 和独立 Web 页负责提供挂载位置。

目标是让开发者在 `capabilities/<id>/` 中提供查询逻辑、数据契约和展示声明，再加入[启用清单](../../workspace/enabled.json)，即可使用已有的通用组件。新增普通查询无需编写专属页面、CSS、OpenUI 解析器或 DSH 插槽。

## 1. 用同一工具验证布局由谁决定

用户正在左栏为 T-1001 填写备注，在右侧问「最近一个月有多少张发票工单？」。Agent 选择 `tickets_query`，工具声明允许在会话中使用 OpenUI。服务端查询一次，卡片显示 `totalCount`，左栏草稿保持原样。

| 同一个工具、同一组筛选条件 | 模型可选择的展示 | 数据依据 |
| --- | --- | --- |
| 只告诉我总数 | 一个数字指标 | `totalCount` |
| 列出工单号和标题 | 两列表格 | `rows[].id`、`rows[].title` |
| 先看明细，再放筛选条件 | 表格在前，筛选器在后 | `rows`、可编辑输入及实际执行条件 |
| 按类型统计 | 服务端提供分组结果后可选柱状图 | 需要完整分组数据，不能从截断的明细推算 |

点击「打开办理」触发另一个工具 `ticket_open`。Runtime 重新核验权限和当前草稿，随后按该工具的声明打开原有 Form。卡片本身没有提交备注或分诊的权限。

### 本轮实现结果

- 工单目录只保留 [Schema](../../capabilities/ticket-query/schema.ts)、[能力声明](../../capabilities/ticket-query/capability.ts)和[提示词](../../capabilities/ticket-query/prompt.ts)，不再包含专属 React 表格、组件库或 CSS。
- 组件顺序、预置列、指标与图表由程序决定。筛选与表格交换顺序后仍按程序渲染，条件摘要和数量只读取 Query 结果。
- 首屏复用保存的同一次 Resolver 快照。筛选改变时同一工具恰好重查一次，不会再次执行首屏查询。
- 同一套 Renderer 已用于工单、天气和行情，Web 与 DSH 都从工具声明自动接入。

## 2. 从注册到展示

```mermaid
flowchart TD
    Capability["Application / Capability 注册 Tool、Resolver 和可选 Surface"] --> Catalog["Agentic UI 工具目录"]
    Catalog --> Offer["按会话授权和宿主支持情况生成工具与提示词"]
    User["用户请求"] --> Agent["Agent 选择业务工具和参数"]
    Offer --> Agent
    Agent --> Runtime["Runtime 校验身份、工具和参数"]
    Runtime --> Read["Resolver 取数一次并校验输出"]
    Read --> Route{"按已选 Tool 的展示声明与会话策略分派"}
    Catalog --> Route
    Route -->|文字| Text["模型可见结果与原生回答"]
    Route -->|定制组件| Custom["按 renderer ID 选择组件"]
    Route -->|OpenUI View| Check["校验布局程序、字段绑定和允许的操作"]
    Check -->|合法| Renderer["共享 OpenUI Renderer"]
    Check -->|无效| Text
    Custom --> Place{"按 placement 挂载"}
    Renderer --> Place
    Place -->|conversation| Answer["会话最终回答"]
    Place -->|workspace| Workspace["工作区导航与回执"]
    Text --> Answer
```

**三个决策发生在不同阶段。** 注册时，开发者声明工具可用的渲染方式和位置。调用时，Runtime 按实际选中的工具执行授权与分派。渲染时，模型提供的程序只能组合该工具允许的组件、字段和交互。布局程序可以随工具调用一起产生，图中的校验步骤无需额外调用模型。

| 维度 | 含义 | 目标取值 |
| --- | --- | --- |
| `surface.kind` | 界面的业务语义 | `view` 只读展示，`form` 由用户办理 |
| `surface.renderer` | 如何生成 UI | `custom` 指定已注册组件，`openui` 使用共享组件库 |
| `surface.placement` | 在哪里展示 | `conversation` 会话回答，`workspace` 工作区 |

三者独立建模，支持范围逐步开放。首版新增 `view + openui + conversation`，保留现有 `view/form + custom + workspace`。后续验证 `view + openui + workspace` 和 `view + custom + conversation`。Form 继续走确定性工作区流程。未支持的组合在装配时给出明确错误。

## 3. 能力作者的目标接口

下列 TypeScript 是拟议接口。现有 [Tool 和 Surface](../../src/application.ts) 仍使用 `answer` 和 `rendererId`。

```ts
defineTool({
  id: 'tickets_query',
  description: '查询待处理工单，返回实际筛选条件、明细和总数。',
  resolver: { input: queryInput, output: queryOutput, resolve: searchTickets },
  toAgent: summarizeTickets,
  surface: {
    kind: 'view',
    id: 'tickets.query',
    title: '待处理工单',
    dataSchema: queryOutput,
    renderer: { type: 'openui' },
    placement: 'conversation',
    filters: {
      days: { label: '时间范围', options: [7, 30] },
      category: { label: '类型', options: ['全部', '发票', '支付', '物流'] },
    },
    rowLinks: [
      { label: '打开办理', source: 'rows', targetTool: 'ticket_open', argsFromRow: { ticketId: 'id' } },
    ],
  },
})
```

- `filters` 声明允许重查的字段与选项。能从输入 Schema 推导的范围、枚举和默认值只维护一份。其余参数保持初次授权调用的值。模型可省略筛选器或改变其位置。
- `rowLinks` 是可选导航声明。装配时校验来源字段和目标输入的兼容性。目标能力未启用或当前会话无权打开时隐藏入口，查询仍能独立运行。模型不得指定目标工具、URL 或工单号。
- 普通查询可以省略两项。展示所需的字段由 `dataSchema` 明确约束。数据含内部字段时，通过显式的展示投影裁剪，再校验客户端契约。示例中查询输出本身即为可展示数据。
- 现有 `rendererId: 'ticket'` 可归一化为 `renderer: { type: 'custom', id: 'ticket' }`，缺省位置为 `workspace`。新旧字段冲突时构建失败。无 Surface 的查询继续返回文字结果。

## 4. 数据和交互生命周期

```mermaid
sequenceDiagram
    participant Agent as Agent
    participant Runtime as Agentic UI Runtime
    participant Service as 业务 Resolver
    participant Host as DSH 或 Web
    participant UI as 通用 OpenUI Renderer
    Agent->>Runtime: 调用已注册工具，携带业务参数和可选布局
    Runtime->>Service: 授权后首次读取
    Service-->>Runtime: 数据和实际执行条件
    Runtime-->>Agent: toAgent 投影
    Runtime-->>Host: 与本次调用关联的展示结果
    Host->>UI: 通过校验的程序和首屏数据
    UI-->>Host: 按程序顺序显示组件
    opt 用户修改筛选条件
        UI->>Runtime: 引用本次展示和变更字段
        Runtime->>Service: 重新授权并查询同一工具
        Service-->>Runtime: 新数据和实际条件
        Runtime-->>UI: 更新该卡片的展示结果
    end
    opt 用户点击行入口
        UI->>Runtime: 展示引用、行标识和已声明的导航入口
        Runtime->>Runtime: 校验实际行、目标工具权限和现有草稿
        Runtime-->>Host: 允许时按目标 Tool 声明导航
    end
```

### 首屏与重查

首版采用 Agent 首查、UI 按需重查。首屏从同一次 Resolver 结果派生两份数据。模型只收到 `toAgent` 投影，界面只收到授权展示字段。[工单查询](../../capabilities/ticket-query/capability.ts)的模型投影最多 20 行，[天气查询](../../capabilities/weather/capability.ts)的模型投影只有摘要，二者都不能直接充当通用展示契约。

宿主用会话、调用标识和工具 ID 关联本轮结果与程序。拟由服务端保存短期展示快照，客户端凭不透明引用按当前身份读取。首个匹配的 `Query` 由共享 `toolProvider` 返回该快照。初始参数与授权调用不一致时拒绝程序，禁止借挂载发起第二次业务读取。明确刷新或有效筛选变化才重新执行 Resolver。每张卡片独立管理状态、请求序号和卸载，迟到响应不得回写。

历史回放优先取仍有权访问的原快照。过期、缺失或版本不兼容时保留可读摘要，提供显式重新查询。权限撤回后隐藏受限数据和操作。仅凭相同工具名或相同参数无法区分不同轮次的结果。

### 程序约束与降级

- 按已注册工具生成最小组件说明和可绑定字段。共享语法每个会话只注入一次。模型可选择标题、组件、列、顺序与布局。业务数值、明细、选项和操作对象以已校验的数据为准。
- 首版每张卡片只绑定当前一个只读查询。禁止跨工具查询、写入指令、自动轮询、任意脚本和模型提供的替代业务数据。服务端复核重查及跳转请求，客户端校验用于提前发现无效程序。
- 行操作从服务端保留的结果行构造目标参数，排序或过滤后仍按稳定行标识定位。打开 Form 后继续沿用 `Binding`、`Action`、`Executor` 和人工确认。业务凭据留在服务端。
- 仅文字会话只保留授权查询和摘要，不注入 UI 生成指令。无合法程序、宿主不支持或渲染失败时显示可读摘要。查询失败时显示错误，空结果才展示空态。只有卡片成功展示时才抑制重复的文字表格。

## 5. 模块边界

| 模块 | 职责 |
| --- | --- |
| [capabilities](../../capabilities/) | 业务输入、输出、取数、模型摘要、可选展示与导航声明 |
| [应用契约](../../src/application.ts)和[工具目录](../../src/runtime/catalog.ts) | 校验工具、Surface、渲染方式、位置与依赖，派生可用工具 |
| [Runtime](../../src/runtime.ts) | 身份、授权、取数、展示快照、分派和交互。核心不导入 React、OpenUI 或 DSH |
| [src/openui](../../src/openui/) | 可选适配器，集中维护组件库、提示词、程序校验、React 渲染和受限的工具调用 |
| [工作台构建](../../workspace/build.ts) | 依据清单按需引入适配器。每个客户端产物只包含一份共享依赖 |
| [DSH](../../workspace/dsh/src/client/answer-card.tsx)和[独立 Web 页](../../workspace/render/mount.ts) | 提供 React 挂载、会话关联、原生回答回退、工作区导航与生命周期 |

优先验证 [OpenUI 官方 React Renderer](https://www.openui.com/docs/openui-lang/renderer) 和 [react-ui 预置组件库](https://www.openui.com/docs/api-reference/react-ui)。表格、筛选、指标、图表先选官方可用子集。若行导航等功能需要扩展，在共享库中补充跨业务组件。服务端按同一份组件规格生成提示词，参考[官方生成流程](https://www.openui.com/docs/build-agents/ui-generation)和[工具执行模式](https://www.openui.com/docs/build-agents/tools)。

本机 DSH Web `0.2.0-rc.2` 提供 React、JSX runtime 和 ReactDOM。[构建脚本](../../workspace/dsh/scripts/build-client.mjs)把这三项标为外部依赖，并在生产构建中压缩。官方组件 CSS 作为文本与共享 Renderer 一起加载，卡片全部卸载后移除，同一页面只注入一份。DSH 对最终回答插槽的处理集中在宿主层，升级时单独回归。

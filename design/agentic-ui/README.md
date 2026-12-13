# Agentic UI 框架

更新于 2026-12-13。状态：**契约已定并有可执行证明**；未搬 RMB 任何代码。样例侧已做到「参数面 + DSH 集成宿主
（左 workspace、右原生会话同屏）」，产品级 UI 壳与正式 DSH 适配器仍未实现。

本文是框架总览：定位、分层、不变量、当前状态，以及与 rmb-edl 仓库 `design/agent-driven/` 的关系。
端口与线形状的权威在 [agentic-ui/README.md](../../README.md)，本文不重复其细节。

## 1. 定位

Agentic Web（rmb-edl 仓库 `design/agent-driven/README.md`）是产品形态的总称：会话是主交互面，Agent 读事实、解释规则，把要办的事转给确定性界面，
业务写入只由员工在界面里按，后端是业务权威。

**Agentic UI 框架**是把其中领域无关的部分抽出来的那一层：界面登记与派生、宿主协调（绑定 / 导航 / 提案 / 确认）、
转交协议，以及两侧接缝（对宿主的端口、对业务域的适配器）。框架不接管任何业务规则。

三条边界先立在这里：

- 实例已实现的部分，不等于框架已经可复用；
- 设计文档里写过的契约，不等于代码里已经存在；
- 主流程跑通，不等于所有分支已确认或已验收。

## 2. 分层与接缝

| 层 | 框架侧 | 领域侧 / 宿主侧 |
|---|---|---|
| 线协议 v3 | 路由表、事件、错误码、版本握手、保留能力 | 业务读写路由由领域自己注册，不进框架路由表 |
| 界面登记 | 登记结构、校验、派生（工具名 / 入参 / 描述 / 提示段） | 每个域一份 `Surface[]` |
| 草稿与材料 | 通用字段声明的两种清洗语义（`partial` / `whole`） | 跨字段规则由领域判 |
| 只读入口 | [createAgenticUI](../../src/runtime.ts) 负责工具、权限、导航、回执和选中 | `UIHostPort` 提供现有会话、工具注册、提示段和 HTTP，插件解析页面目标 |
| 工作流入口 | [createAgenticHost](../../src/host.ts) 复用会话运行时，通过 [workflow](../../src/workflow) 增加任务绑定、提案与确认 | 宿主提供建会话和存储能力，领域负责业务动作 |
| 接缝 | `HostPort`（会话 / 工具 / prompt / http / store） | `DomainAdapter`（身份 / 任务 / 指纹 / 解析 / 校验 / 落锤） |

核心只认端口：本期提供**测试宿主**（内存端口 + 真 node http）用于验证契约；**正式 DSH 适配器不在本期**，
等 RMB 开始迁移时再写，届时反推端口是否够用 —— 调整即改契约并同步契约测试。样例侧已有一份最小 DSH 接入
（`workspace/dsh/`），只用来验证「握手 / 工具 / navigate / 回执 / 集成宿主」能在真会话里成立，不作为适配器契约。

页面功能以**面插件**追加（`src/plugin.ts`，一个插件包可以声明多个面）；决定、取舍与边界见
[plugin-architecture.md](plugin-architecture.md)。

## 3. 不变量

rmb-edl 仓库 `design/agent-driven/README.md` §3 的四条共同不变量，在框架里落成 11 条**可执行**检查（`verifyInvariants`）：

| 共同不变量 | 框架里的可执行断言 |
|---|---|
| 会话只读 | `no-write-tool`、`tool-surface-parity` |
| 写只从确定性界面发生 | `open-is-navigation`、`draft-is-local`、`confirm-credential`、`target-must-be-bound` |
| 界面登记是唯一来源 | `tool-surface-parity`、`unknown-surface-rejected`、`draft-shape-enforced` |
| 后端是业务权威 | `scope-fail-closed`；动作与阻断原因一律取自 `tasks.detail`，框架与模型都不推断 |
| 协议本身 | `protocol-handshake`、`navigate-idempotent` |

检查器不是文档承诺：它真走一遍握手、选中任务、打开、推草稿、落锤两段式与导航回执，失败详情带错误码。
`test/invariants.test.ts` 里另有一条**负向**用例，证明检查器查得出违约（领域把目标解析到别的任务 → `open-is-navigation` 不成立）。

## 4. 当前状态

| 能力 | 状态 | 证据或缺口 |
|---|---|---|
| 契约包（登记 / 草稿 / 端口 / 线协议 / host） | 已实现 | `src/`，服务端零运行时依赖 |
| 可执行不变量（11 条） | 已实现 | `src/invariants.ts`；`test/invariants.test.ts` 含正向与负向 |
| 测试宿主（内存端口 + 真 http + SSE） | 已实现 | `src/testing/host.ts` |
| 最小第二域样例（工单） | 已实现 | `test/fixtures/tickets/`（测试夹具，不在 `plugins/` 里）；登记里没有任何 RMB 概念 |
| 面插件契约与组合器 | 已实现 | `src/plugin.ts`：`SurfacePlugin` + `composeSurfacePlugins`（认领 / 合并 / 分派，冲突装配期失败）；`test/plugin.test.ts` |
| 最小闭环样例（workspace 组合根） | 已实现 | `workspace/`：组合 `hello-world`、`weather`、`quotes` 与 `files` 四个插件，浏览器打开 `127.0.0.1:7802/ui/` 点按钮，走通「会话 → 工具 → navigate → view 注册表 → 界面」 |
| 类型化 DSL 与共享组件 | 已实现最小子集 | [Hello](../../plugins/hello-world)、[Weather](../../plugins/weather)、[Quotes](../../plugins/quotes) 和 [Files](../../plugins/files) 均使用 `definePlugin`、`defineView`、`defineRenderer`，两端由 [enabled.json](../../workspace/enabled.json) 驱动 |
| 参数面（面带必填入参） | 已实现 | `hello.person`：`params[]` → 工具 schema（`required: ["name"]`）→ 运行时 `inputSchema.parse` 拒缺参且不推事件 → 插件按 `name` 生成问候语 |
| 会话隔离（协议 v3） | 已实现 | 按会话限制工具、提示、SSE、回执和选中。DSH 为同一已认证操作员按需创建图形、文字两个演示会话，通过 `?agentic=1` 进入工作台 |
| 界面选中回传（协议 v2 引入） | 已实现 | `POST /selection` + `selection-changed` + `selection-context` 段（order 9200，随下一条 prompt 带入一次即消费）；面声明 `selection: { noun, max? }` 才可选；四条边界见 [plugin-architecture §9](plugin-architecture.md#9-框架扩展记录界面选中回传2026-12-12)；第一个使用者是 `files.browse` |
| DSH 集成宿主（左 workspace、右原生会话） | 已实现（示例） | `workspace/dsh/src/client/`：注册自有 `main` 面板 + `selectPanel`，左栏按 `views.tsx` 的 view 注册表渲染；真会话里「跟张三打个招呼」/「看下最新的上证指数」→ 左栏画出对应页面，回执 200 |
| 契约测试与样例域端到端 | 已实现 | `npm test`（`node --test 'test/*.test.ts'`）全绿；`npm run typecheck` 类型自洽 |
| DSH 适配器（把端口接到 DSH） | 示例侧最小接入已实现，产品接入未做 | `workspace/dsh/index.js` 把 `UIHostPort` 接到 DSH 工具 / HTTP / 会话；正式适配器随 RMB 迁移再写 |
| 确定性界面壳 | 未实现（产品级） | 本期只定「壳必须实现什么」（消费事件、渲染提案、应用导航并 ack、展示确认摘要、落锤按钮），不定组件结构；样例壳已随 workspace 落地（`workspace/ui/` 两个静态壳、`workspace/dsh/src/client/` 集成面板） |
| 业务回执 / 表单实例与版本 / 提交幂等 | 未实现（契约已定形状） | `RESERVED`；测试断言它们**不出现**；实现前按 rmb-edl 仓库 `design/agent-driven/README.md` §7 评审 |
| RMB 迁移 | 未开始 | 差距清单见 rmb-edl 仓库 `design/agentic-ui/rmb-gap.md`，只列不迁 |

## 5. 与 design/agent-driven 的关系

- 那边的文档群是**实例与产品设计**：总称、术语、四条共同不变量、框架分层与领域接缝、当前状态与缺口。
  术语以 rmb-edl 仓库 `design/agent-driven/README.md` §2 为准，本文不另立一套。
- 本文与 [agentic-ui README](../../README.md) 是**框架契约**：把那边的接缝落成可执行的登记、端口与线形状。
- 两边不互相改写状态结论：实例侧的「已实现」仍以 RMB 代码为准，框架侧的「已实现」以本仓库的代码与测试为准。

## 6. 文档地图

| 文档 | 负责什么 |
|---|---|
| 本文 | 框架定位、分层、不变量、当前状态、与实例文档的关系 |
| [架构评审与工作流验证](architecture-review.md) | 入口选择、Tickets 工作流、四个插件的 DSL 比较与兼容迁移 |
| [v0.2 修改计划](v0.2-plan.md) | 实施进度与验收记录，涵盖会话隔离、插件 DSL、天气视图、迁移顺序与验收条件 |
| [agentic-ui/README.md](../../README.md) | 契约权威：登记结构与派生、草稿语义、两侧端口、线协议 v3（含 §7.1 界面选中回传）、确认两段式、不变量清单、扩展方式 |
| [plugin-architecture.md](plugin-architecture.md) | 设计决策：页面功能以面插件追加（背景、决定、取舍、边界、加插件步骤 §6、框架不足时的纪律、§9 选中回传扩展记录） |
| [sequence.md](sequence.md) | 按现码画的顺序图：全景、进程侧装配、页面装载、一句打招呼的主链、选中回传（§4.3）、缺参失败路径、两条运行路径对照、步骤与代码落点对照 |
| rmb-edl 仓库 `design/agentic-ui/rmb-gap.md` | RMB 现状 → 契约映射的差距清单（可平移 / 需泛化 / 留领域），只列不迁 |
| rmb-edl 仓库 `design/agent-driven/README.md` | Agentic Web 总称、术语、共同不变量、实例侧状态与后续评审 |

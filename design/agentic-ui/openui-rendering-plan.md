# 通用 OpenUI 渲染实施计划

2026-12-14 · 已实施 · [目标设计与时序图](openui-rendering.md) · [设计索引](README.md)

**首个交付目标**是让 `tickets_query` 在 DSH 和独立 Web 页使用同一个通用 Renderer。相同工具、参数和数据可以生成不同布局，工单能力目录只保留业务契约、取数和展示声明。随后用天气和行情验证跨业务复用。

保留现有工单卡片作为迁移基线。每一阶段都可以独立评审。第 01 阶段验证依赖可行性，第 04 阶段交付端到端工单示例，第 05 阶段验证泛化，第 06 阶段再清理兼容代码。

## 01　验证通用 Renderer 与宿主兼容性

- [x] 使用 `@openuidev/react-lang` 1.3.0 的 `Renderer` 和 `@openuidev/react-ui` 0.20.3 的预置组件，在 Web 与 DSH 使用同一程序挂载。组合固定为 `@openuidev/lang-core` 1.3.0、React 19.2.7 和 Zod 3.25.76。
- [x] 验证指标、可选列的表格、下拉筛选、布局容器和图表。自动化交换表格与筛选顺序并检查程序结构，实际页面验证三种业务卡片。
- [x] [DSH 客户端构建](../../workspace/dsh/scripts/build-client.mjs)把 React、JSX runtime、ReactDOM 标记为宿主外部依赖，生产构建启用压缩。[共享打包器](../../workspace/build.ts)以文本载入官方 CSS 并在共享 Renderer 中引用计数注入。
- [x] DSH 同轮工具调用使用稳定 `callId`。实际验证折叠/展开工具过程只有一份最终回答，自动化验证历史回放、会话隔离、无新程序回退和仅文字会话。

**通过条件**　同一份程序在两个宿主中得到等价的交互，交换节点顺序后屏幕顺序同步变化。无重复 React、样式串扰和浏览器异常。记录基线与试验包大小。若预置组件不兼容，先验证官方 Renderer 配合最小共享组件库。若调用标识无法可靠贯通，先确定服务端签发的结果引用如何随同一次工具结果送达，禁止按最近一次同名调用猜测。

## 02　让已注册的 Tool 决定展示方式

- [x] [应用契约](../../src/application.ts)和[目录校验](../../src/runtime/catalog.ts)支持 `renderer`、`placement`、`filters` 与 `rowLinks`。旧 `rendererId` 归一化为工作区定制组件，新旧字段冲突在装配时失败。
- [x] conversation OpenUI 查询作为只读工具进入文字会话，同时只在交互会话附加 `card` 参数和回答提示。Form 仍只进入有办理权限的工作区。
- [x] [工作区调用](../../src/runtime/workspace.ts)把 conversation OpenUI 作为 `answered` 结果并保存展示快照，不重载工作区主界面、草稿、建议或确认状态。工作区 View/Form 继续使用原有导航和回执。
- [x] [注册表生成](../../workspace/build.ts)与[视图校验](../../src/renderer-check.ts)按启用清单生成回答组。多个能力共享一个 Renderer，能力不再各自提供 `client.tsx`。

**通过条件**　只增加能力目录和启用 ID 即可注册通用查询，无须提供业务 `client.tsx`。非法组合、字段映射错误和冲突声明在构建时失败。现有定制 View、Form 和外部应用包仍能独立加载。

## 03　贯通首屏数据、程序校验与重查

- [x] [运行时](../../src/runtime.ts)从一次授权读取派生模型投影和展示快照。UI 数据来自显式 Surface Schema，展示快照不含 Binding、入口引用或凭据。快照限制为每会话 64 份、30 分钟有效，并按 `callId` 失效。
- [x] 框架只向有查询权限的交互会话附加可选 `card` 参数，Resolver 执行前剥离。程序无效时保留已授权的普通文字结果。
- [x] [src/openui](../../src/openui/) 集中管理程序校验、共享 Renderer、提示词约束、筛选调用和行入口扩展。由工具声明校验字段、选项与行映射，不再查找固定业务节点。
- [x] 首屏读取同一次 Resolver 保存的快照。筛选变化经 Runtime 校验声明字段、选项和授权后重查同一工具。跨工具 Query、伪造值、写入、Modal、EditableTable、默认数据和定时刷新会被拒绝。
- [x] [DSH 服务端](../../workspace/dsh/index.js)和[开发宿主](../../workspace/run.ts)接入相同 OpenUI 协议。行入口 HTTP 回执已统一为宿主工具结果形状，浏览器和 DSH 都能直接判断成功。

**通过条件**　首屏一次 Resolver 调用，重新渲染零次，有效筛选变更各一次且不调用模型。多卡并发、同工具多轮次、迟到响应和卸载互不干扰。权限撤回或引用过期后不可读取旧数据。

## 04　迁移工单查询，保留原有办理流程

- [x] [ticket-query](../../capabilities/ticket-query/) 已改为声明式 OpenUI View，提供筛选选项、数据字段和到 `ticket_open` 的行映射。专属 React 表格、组件库、CSS 和固定节点顺序均已删除。
- [x] 程序可组合指标、表格、筛选和条件摘要。数量、生效条件、工单号与行对象都从 Query 数据读取，列表截断由 `rows` 与 `totalCount` 分开表达。
- [x] [DSH 回答适配器](../../workspace/dsh/src/client/answer-card.tsx)与[开发页](../../workspace/ui/app.js)使用同一 Renderer 入口。卡片成功展示后不再附带重复 Markdown 表格，仅文字和无效程序保留原生回答。
- [x] 点击结果行只提交服务端行标识，再按授权打开 [ticket_open](../../capabilities/tickets/capability.ts)。查询与办理权限独立，工作区已有表单状态仍由原流程保护。

**通过条件**　开发页和 DSH 都可演示。折叠或展开工具过程始终只有一个最终回答。查询不导航，点击才打开目标工单。关闭 `tickets` 后仍能查询，关闭 `ticket-query` 后仍能办理。

## 05　用第二、第三种业务验证泛化

| 能力 | 复用的业务数据 | 验收场景 |
| --- | --- | --- |
| [天气](../../capabilities/weather/capability.ts) | 城市、日期、温度、降水概率、来源及更新时间 | 同一份预报切换每日表格和温度趋势图。保留已有工作区天气视图与文字摘要 |
| [行情](../../capabilities/quotes/capability.ts) | 标的、价格、涨跌幅、时间与缺失项 | 同一份快照切换指标、比较表和涨跌幅图。缺失数据不补零，单时点快照不画历史趋势 |

- [x] 天气和行情复用已有 Resolver 与离线固定数据，各自新增一个 conversation OpenUI 查询工具，同时保留原工作区 View 和文字工具。
- [x] 两个能力均无专属 OpenUI 页面、业务 CSS、独立依赖或宿主分支。Weather 展示指标、筛选、表格和温度趋势，Quotes 展示指标、比较表和涨跌幅图。
- [x] 自动化检查单独启用、同时启用和全部关闭。两个能力共用一份 OpenUI Renderer 依赖，全部关闭时依赖不进入客户端包。

**通过条件**　工单、天气、行情三种数据结构共用渲染器。新增第二种业务若需要修改共享渲染器，先回到第 03 阶段解决共性缺口，再用第三种业务独立验证。

## 06　移除专属实现并完成回归

- [x] 自动化用例不再依赖工单专属组件名、`.oc-row` 或固定列顺序，覆盖字段来源、筛选合法性、调用隔离、权限、行定位和回执形状。
- [x] 无效程序、缺少宿主能力和查询失败均回退文字，旧工作区定制 View/Form 接口继续保留。工单专属绘制与组件库已移除。
- [x] 已更新[设计索引](README.md)、[现行契约](modules.md)、[工单说明](../../capabilities/ticket-query/README.md)、根 README 和本文验收记录。

### 回归清单

| 检查项 | 预期结果 |
| --- | --- |
| 相同数据，改变程序顺序、列和组件 | DOM 顺序随程序变化，指标模式没有表格 |
| 初次加载、折叠、恢复、改筛选 | 首屏只读一次，折叠不重查，有效变更一次一查 |
| 会话 A 与 B、同工具多轮调用 | 快照按调用关联，结果和筛选状态不串用 |
| 非法字段、越权操作、伪造行标识 | 拒绝请求，不读取其他工具，不打开错误对象 |
| 程序无效、数据为空、查询失败 | 分别显示可读摘要、真实空态、错误提示 |
| 文字会话、普通 DSH 会话 | 无生成式提示词或额外卡片，已有授权不扩大 |
| 工作区已有 Form | 查询不改变草稿、建议、绑定和确认状态 |

最终交付沿用[构建测试](../../test/catalog.test.ts)、[OpenUI 测试](../../test/openui-plugin.test.ts)、[回答选择测试](../../test/dsh-answer.test.ts)和[工单端到端测试](../../test/tickets.e2e.test.ts)。在仓库根目录运行以下命令，并另行执行两个宿主的浏览器验收。

```sh
npm run test:openui
npm run typecheck
npm test
npm --prefix workspace/dsh run build
```

### 实施结果

2026-12-14 在仓库当前工作区完成以下验证。

| 项目 | 结果 |
| --- | --- |
| 实际依赖 | `@openuidev/lang-core` 1.3.0、`@openuidev/react-lang` 1.3.0、`@openuidev/react-ui` 0.20.3、React 19.2.7、Zod 3.25.76 |
| 自动化 | `npm test` 194/194；`npm run test:openui` 27/27；`npm run typecheck` 通过；DSH 客户端构建与类型检查通过 |
| 开发页 | 工单、天气、行情三张卡片同时显示；工单近 7 天筛选从 3 条变为 2 条；点击 T-1018 打开 Form；天气趋势图、行情柱状图正常 |
| DSH `0.2.0-rc.2` | 真模型调用 `tickets_query` 后显示单张回答卡片；展开/收起工具过程不复制卡片；近 7 天筛选重查为 2 条；T-1018 行入口打开左侧 Form；仅文字会话保留原生 Markdown |
| 包体 | `workspace/build/views.js` 3,565,820 字节；DSH `lib/client.js` 3,416,136 字节。官方 layered CSS 单项为 363,427 字节 |
| 依赖与样式 | DSH 把 React、JSX runtime、ReactDOM 外部化。共享 Renderer 以引用计数在 `document.head` 注入一份 CSS，全部卡片卸载后移除 |

已知限制：

- 首版只开放 `view + openui + conversation`。工作区 OpenUI、会话内定制 View、多数据源组合和流式 UI 仍需单独设计。
- 构建按能力清单整体引入官方 `react-ui` 库，两个客户端产物均约 3.4–3.6 MB。按组件签名做 tree shaking 需要上游导出更细的组件入口。
- 样式通过共享 `<style>` 注入，不使用 Shadow DOM。实际 Web/DSH 页面未观察到业务样式串扰，升级官方组件库时仍需单独回归。
- 展示快照保存在 Runtime 内存，TTL 为 30 分钟，每会话最多 64 份。宿主重启或快照过期后保留文字回答，需要用户重新查询。

### 回退与后续范围

迁移期间按工具切换声明，每次只启用一套渲染路径。单项迁移失败时恢复该工具的原声明和客户端入口，重新构建并重启宿主。运行时缺少渲染能力时保留授权文字摘要。回退与重试均不得自动执行行操作或提交表单。

首版完成后再独立评估工作区 OpenUI View、会话内定制 View、多个数据源组合和流式渲染。生成式表单提交不在本计划内。

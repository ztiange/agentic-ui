# OpenUI 工单查询

在 DSH 或开发页的交互会话提问「最近一个月发票类待处理工单有哪些？」。最终回答显示一张可按时间范围、工单类型重查的 OpenUI 卡片。展开或收起工具过程不会复制卡片，仅文字会话继续使用原生回答。

| 能力 | 工具 | 职责 |
| --- | --- | --- |
| [ticket-query](capability.ts) | `tickets_query` | 只读查询。声明数据契约、筛选范围、OpenUI Renderer 和到办理工具的受控行入口。 |
| [tickets](../tickets/capability.ts) | `ticket_open` | 在左侧工作区打开原有 Form。备注和分诊仍由用户操作。 |

## 文件边界

- [schema.ts](schema.ts) 是 Resolver、模型投影和展示共用的数据契约。
- [capability.ts](capability.ts) 声明 `surface.renderer: { type: 'openui' }`、`placement: 'conversation'`、筛选字段和 `rowLinks`。目录里没有工单专属 React 页面、组件库或 CSS。
- [prompt.ts](prompt.ts) 提供回答提示词和默认 `openui-lang` 程序。程序只能对 `tickets_query` 发起一次只读 Query，业务数值、生效条件和行标识都从 Query 结果读取。
- [根构建器](../../workspace/build.ts) 发现 OpenUI 工具后按需接入一次共享 [`src/openui/answer.tsx`](../../src/openui/answer.tsx)。开发页和 DSH 使用同一个 Renderer。

## 首屏与交互

1. 模型调用 `tickets_query`，同一调用提交 `days`、`category` 和可选的卡片程序。
2. Runtime 授权后只执行一次 Resolver，把 `toAgent` 文字投影交给模型，并把界面数据保存为短期展示快照。快照按会话、工具和调用 `callId` 关联，默认有效 30 分钟，每会话最多保留 64 份。
3. Renderer 的首个 Query 读取同一份快照，不会再次取数。用户改变已声明筛选时，`/agentic/openui/query` 校验字段和合法选项后重查同一工具。
4. 用户点击「打开办理」时，`/agentic/openui/row` 只接受服务端结果中的 `rowId` 和已声明入口，再由 `ticket_open` 打开原有 Form。缺少办理权限、快照过期、伪造行号或跨工具引用都会被拒绝。

查询和办理是独立能力。只启用 `ticket-query` 时仍能显示卡片，但不显示可点击的办理按钮；停用 `ticket-query` 后，`ticket_open` 及其工作区 Form 不受影响。

## 扩展另一个 OpenUI 能力

1. 在 `capabilities/<id>/` 定义业务 Resolver 和输出 Schema。
2. 增加一个只读 Tool，声明 `surface.kind: 'view'`、`renderer: { type: 'openui' }`、`placement: 'conversation'`，按需声明 `filters` 和 `rowLinks`。
3. 在 `answer.prompt` 中提供该 Tool 的 `openui-lang` 程序约束，在 `answer.demo` 中提供可离线验证的初始程序与业务参数。
4. 加入[启用清单](../../workspace/enabled.json)并重建宿主。不需要业务 `client.tsx`，也不需要安装第二份 OpenUI 依赖。

天气与行情按同样方式各声明一个工具，分别展示指标、表格和图表。构建测试验证两个能力共享一份 Renderer 依赖，全部关闭时依赖不进入浏览器包。

## 验证

```sh
npm run test:openui
npm run typecheck
npm test
npm --prefix workspace/dsh run build
```

2026-12-14 的实际验收结果、依赖版本、包体和已知限制见[通用 OpenUI 渲染实施计划](../../design/agentic-ui/openui-rendering-plan.md#实施结果)。

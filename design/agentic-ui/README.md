# Agentic UI 设计索引

**一个允许 Agent 在确定性业务边界内，通过自然语言与结构化交互协同完成业务任务的框架。**

## 当前实现

1. [三模块设计与 UML](modules.md) 描述依赖方向、两类会话和表单授权。
2. [运行与协议](../../README.md) 包含 v4 线协议、顺序图、开发页和 DSH 配置。
3. [插件示例](plugin-examples.md) 对照天气与工单，展示直接访问和待办访问如何复用同一 Form。
4. [可运行示例](examples/plugin-walkthrough.ts) 离线演示模型读取、人工采用与表单提交。

| 关注点 | 定义 | 验证 |
|---|---|---|
| 插件只提供工具 | [Plugin](../../src/plugin.ts) | [插件契约](../../test/plugin.test.ts) |
| 主题会话与漫游会话 | [Runtime](../../src/runtime.ts) | [会话恢复](../../test/runtime.test.ts) |
| 待办映射为带上下文的主题 | [TaskDriver](../../src/task-driver.ts) | [任务切换与确认](../../test/workflow.test.ts) |
| 实际业务端授权 | [工单 mock](../../workspace/mock-tickets.ts) | [HTTP 端到端](../../test/tickets.e2e.test.ts) |
| DSH 宿主 | [插件入口](../../workspace/dsh/index.js) | [宿主注册及导航工具](../../test/dsh-entry.test.ts) |

当前 TypeScript 声明只覆盖 Tool、Action、数据契约及组件。独立 DSL 和 EDL 适配留给后续迭代。业务系统可以自行通过状态机推导可用动作，将结果作为 Binding.offers 返回。

## 设计演进

以下文档保留当时的取舍和历史接口，现行接口以三模块设计和源代码为准。

- [早期业务能力方案](capability-plan.md) 和独立的 [BusinessPort 实验](examples/business-port.ts)
- [旧版插件架构](plugin-architecture.md)、[旧版顺序图](sequence.md)
- [架构评审](architecture-review.md)、[早期修改计划](v0.2-plan.md)

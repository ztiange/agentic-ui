# Agentic UI 设计索引

**一个允许 Agent 在确定性业务边界内，通过自然语言与结构化交互协同完成业务任务的框架。**

## 交互设计

1. [Agentic UI 的交互与导航模式](navigation.md) 说明 View 与 Form 的展示位置、会话和表单的协作方式，以及不同导航入口对工作区、会话和当前输入的影响。
2. [Form 与会话的编辑接口](form-conversation.md) 说明 Agent 如何通过 `getValues()` 读取完整的授权 JSON，通过 `propose()` 提出增量修改，以及框架如何核对字段冲突。第 7 节对照已落地的可选能力 `formEditing: 1` 与未迁移表单的兼容路径。

## 接入规范

[Agentic Form 接入规范（草案 0.1）](agentic-form-spec.md) 面向已有表单的接入者，定义四项适配能力、生命周期事件、写入冲突处理和验收用例。

## 实施计划

[Agentic Form 代码修改计划](agentic-form-plan.md) 对照 v4 梳理改动范围，以工单为首个接入示例，列出实施顺序、兼容策略与 F01–F13 验收安排；当前实现与剩余缺口见该文档第 3、5 节。

## 当前实现

1. [三模块设计与 UML](modules.md) 描述依赖方向、两类会话和表单授权。
2. [运行与协议](../../README.md) 包含 v4 线协议、顺序图、开发页和 DSH 配置。
3. [能力示例](capability-examples.md) 对照天气与工单，展示直接访问和待办访问如何复用同一 Form。
4. [端到端用例](../../test/capability-walkthrough.test.ts) 离线验证天气查询、读取表单、采用建议、保存备注和分诊确认。第三方插件示例见[工单回访应用](../../examples/dsh-tickets/)。
5. [通用 OpenUI 渲染设计](openui-rendering.md) 说明 Tool 声明如何决定会话内卡片、重查与受控行入口。
6. [通用 OpenUI 渲染实施计划](openui-rendering-plan.md) 记录版本、测试和双宿主验收结果。

| 关注点 | 定义 | 验证 |
|---|---|---|
| 应用组合业务能力 | [Application 与 Capability](../../src/application.ts) | [能力契约](../../test/capability.test.ts) |
| 主题会话与漫游会话 | [Runtime](../../src/runtime.ts) | [会话恢复](../../test/runtime.test.ts) |
| 待办映射为带上下文的主题 | [TaskDriver](../../src/task-driver.ts) | [任务切换与确认](../../test/workflow.test.ts) |
| 实际业务端授权 | [工单 mock](../../workspace/mock-tickets.ts) | [HTTP 端到端](../../test/tickets.e2e.test.ts) |
| DSH 宿主 | [插件入口](../../workspace/dsh/index.js) | [宿主注册及导航工具](../../test/dsh-entry.test.ts) |

当前 TypeScript 声明只覆盖 Tool、Action、数据契约及组件。独立 DSL 和 EDL 适配留给后续迭代。业务系统可以自行通过状态机推导可用动作，将结果作为 Binding.offers 返回。

## 设计演进

以下文档保留当时的取舍和历史接口，现行接口以三模块设计和源代码为准。

- [早期业务能力方案](capability-plan.md) 记录了 `BusinessPort` 实验。当前入口权限和确认规则见[工单测试](../../test/mock-tickets.test.ts)与[工作流测试](../../test/workflow.test.ts)。
- [旧版插件架构](plugin-architecture.md)、[旧版顺序图](sequence.md)
- [架构评审](architecture-review.md)、[早期修改计划](v0.2-plan.md)

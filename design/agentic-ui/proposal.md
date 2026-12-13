# Proposal · Form 两阶段填写

**Agent 提出建议，用户采用后才填入表单。** 采用只更新草稿。保存备注、提交分诊等业务操作仍由用户单独发起。

本设计沿用 v4 协议，以现有工单为例。Runtime 已统一处理建议，工作区的公共渲染层还需要统一展示和应用建议。

## 用户看到什么

在「发票抬头需要修改」待办中，用户的办理备注为「待核实」，分诊结果已选「退回」，尚未保存草稿。用户在 DSH 会话中说「把办理备注改成请核对新抬头」。工作区在表单上方显示以下提示。

> **助手建议修改办理备注**
>
> 请核对新抬头
>
> 〔采用〕　〔忽略〕

| 状态 | 办理备注 | 分诊结果 |
|---|---|---|
| 收到建议，等待选择 | 待核实 | 退回 |
| 选择「忽略」后 | 待核实 | 退回 |
| 选择「采用」后 | 请核对新抬头 | 退回 |

采用或忽略成功后提示消失。两种操作都不会新增工单备注或提交分诊。

## 沿用现有契约

```ts
type Proposal = {
  proposalId: string
  payload: Record<string, unknown>
}
```

1. **提出建议**　[Form](../../capabilities/tickets/capability.ts) 用 `agentFields` 声明可建议字段。工单只允许 `note`。Agent 调用 `ticket_open`，传入 `draft: { note: '请核对新抬头' }`。[Runtime](../../src/runtime/forms.ts) 核对可建议、当前可写的字段，拒绝越权字段和空建议。
2. **展示建议**　[工作区状态](../../src/runtime/workspace.ts) 把校验后的增量放在 `form.proposal.payload`，保持 `form.draft` 和 `draftVersion` 不变。首次打开时建议随导航下发，已打开时通过 `proposal` 事件通知刷新。两条路径都从 `form.proposal` 读取建议。
3. **处理建议**　用户选择后，[客户端](../../src/client.ts) 调用 `formActions(sessionId, form).settle(outcome)`。请求只带会话 ID、建议 ID 和选择。Runtime 复核建议与权限。`accepted` 将建议内容合入草稿，`draftVersion` 加一。`dismissed` 保留草稿和版本。工作区收到 `proposal-settled` 后刷新。

每个会话的主表单只保留一条待处理建议。新建议替换旧建议，保存草稿或重置表单会清除建议。旧 ID 不能再次采用。会话、表单实例和草稿版本由工作区管理，Proposal 无需重复携带。

## 前端对齐范围

1. **统一提示**　将[工单组件](../../capabilities/tickets/client.tsx)里的建议区移到开发页和 DSH 共用的[渲染入口](../../src/client.ts)。有建议时逐项显示字段名称和建议值，整条采用或忽略。能力负责业务字段、显示名称和业务动作。没有建议时不显示提示区。
2. **只填涉及的字段**　同一表单实例中，建议到达和忽略都要保留当前输入。采用成功后只更新 `payload` 中的字段。其他未保存的输入留在浏览器，不随采用一起保存。

**当前差距**　工单组件用 `draftVersion` 作为编辑器挂载标识的一部分，采用后会从已保存草稿重建整个编辑器，可能清空未保存的分诊结果。[DSH 面板](../../workspace/dsh/src/client/index.tsx)也使用仅导航事件携带的 `commandId` 作为组件标识，刷新快照时可能重建表单。对齐时应按会话和表单实例保持编辑器稳定，以上表为验收用例。

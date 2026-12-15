# 从 Tool 理解天气和工单

在仓库根目录运行 `node --test test/capability-walkthrough.test.ts` 验证下面的路径。[端到端用例](../../test/capability-walkthrough.test.ts)使用固定天气数据和内存工单，在本机临时端口模拟浏览器连接，无需模型或外部服务，`npm test` 也会执行它。三段用例分别覆盖天气查询与卡片、直接入口的建议与保存、待办入口的分诊确认。

| 概念 | 天气 | 工单 |
|---|---|---|
| Application | `demo` | `support` |
| Capability | [weather](../../capabilities/weather/capability.ts) | [tickets](../../capabilities/tickets/capability.ts) |
| Tool | `weather_query`、`greet_ui_weather_forecast` | `ticket_open` |
| Resolver | 按城市和天数读预报，两种工具共享 | 按工单号或可信入口读取工单和授权 |
| toAgent | 文字摘要 | 编号、标题、状态和描述 |
| Surface | 查询无界面，预报工具有 View | `ticket.detail` 是 Form |
| Action | 无 | `addNote` 和 `triage`，本次可用动作取决于授权 |
| Executor | 无 | 每个动作独立校验输入，两者调用同一个业务服务 |

以下片段分别展示两个应用的装配方式。运行完整示例时先安装两个应用，再挂载 Runtime。

## 一次查询，两种呈现

```ts
const weather = createWeatherCapability({ load: fixtureForecast })
runtime.install({ id: 'demo', name: '通用示例', capabilities: [weather] })
const [query, forecast] = weather.tools
const call = { args: { city: '上海' } }
await agent.invoke({ ...call, toolId: query.id })
await agent.invoke({ ...call, toolId: forecast.id })
```

两次调用分别读一次数据。模型只得到摘要。第二次调用还向当前工作区发送包含逐日预报的导航事件。[卡片](../../capabilities/weather/client.tsx)可以切换日期、加入对话。已打开表单时，卡片成为临时预览。

## 同一表单，两种入口

```ts
const { tickets, tasks } = createMockTickets('alice')
const support = createTicketsCapability({ tickets })
const [open] = support.tools
runtime.install({ id: 'support', name: '工单服务', skills: ['ticket-common'], capabilities: [support] })

const profile = { tools: [open.id], context: {}, skills: [] }
const free = await runtime.openFree(profile)
await runtime.agentFor(free).invoke({ toolId: open.id, args: { ticketId: 'T-1001' } })

const driver = createTaskDriver(tasks, runtime)
driver.register({
  taskType: 'ticket.triage',
  tool: open,
  mapInput: () => ({}),
  getProfile: task => ({ ...profile, context: { title: task.title } }),
})
const task = await driver.openNext()
```

直接打开用工单号定位，用户可以保存备注。待办入口由 TaskDriver 传入服务端签发的入口引用，增加分诊权限。若同时给出工单号，业务端核对二者是否指向同一对象。

用例在直接入口通过 `mount.register()` 注册[工单适配器](../../capabilities/tickets/form.client.ts)，再用 `capture(contextRef)` 把当前输入关联到消息。`form_get_values` 读到「待核实」，`form_propose` 建议改为「请核对抬头」。采用建议只更新表单，保存后从待办入口打开同一张工单才能读到这条新备注。

[工单组件](../../capabilities/tickets/client.tsx)按 `form.actions` 显示按钮，只把当前动作允许的字段提交给工作区。Agent 可建议 `note`，分诊结果由用户选择。保存备注不办结任务。提交分诊会得到摘要和一次性句柄，在确认后由[业务端](../../workspace/mock-tickets.ts)判断是否办结。

import type { Fields } from '../../src/application.ts'

export const QUERY_PROGRAM = `$days = "30"
$category = "发票"
data = Query("tickets_query", { days: $days, category: $category })
daysFilter = Select("days", [SelectItem("7", "近 7 天"), SelectItem("30", "近 30 天")], "时间范围", {}, $days)
categoryFilter = Select("category", [SelectItem("全部", "全部"), SelectItem("发票", "发票"), SelectItem("支付", "支付"), SelectItem("物流", "物流")], "工单类型", {}, $category)
filters = Stack([daysFilter, categoryFilter], "row", "s", "end", "start", true)
total = Stack([MetricIndicatorInline("" + data.totalCount, "张符合条件的工单")])
actions = @Each(data.rows, "ticket", Button("打开办理", { type: "agentic_row", params: { rowId: ticket.id } }, "secondary", "normal", "extra-small"))
tickets = Table([Col("工单号", data.rows.id), Col("标题", data.rows.title), Col("类型", data.rows.category), Col("创建日期", data.rows.createdAt), Col("办理", actions, "action")])
body = @Count(data.rows) > 0 ? tickets : TextContent("没有符合条件的工单", "small")
root = Stack([Card([InlineHeader("最近待处理工单", data.appliedDays + " 天 · " + data.appliedCategory + " · 数据来自本次授权查询"), total, filters, body])])`

export function ticketPrompt(inputSchema: Fields, mode: 'chat' | 'demo') {
  void inputSchema
  return [
    mode === 'chat'
      ? '使用 tickets_query 时只调用一次工具，同时传 days、category 和完整的 card 程序。最终回答不要再用 Markdown 表格复述数据，只回复一句简短说明。'
      : '按用户问题生成一张工单查询卡片。只输出完整的 openui-lang 程序。',
    '卡片必须恰好包含一次 Query("tickets_query", ...)，不得包含 Mutation、Form、定时刷新或默认数据。$days 和 $category 必须同时用于 Query 和对应 Select。',
    '可以改变标题、列、组件与顺序，例如只显示 MetricIndicatorInline 总数，或先 Table 后筛选。表单值、数量、生效筛选条件和条件摘要只能来自 data 属性；不得写死工单号、数量或行对象。',
    '打开办理使用 Button("打开办理", { type: "agentic_row", params: { rowId: ticket.id } }, ...) 放在 @Each(data.rows, "ticket", ...) 中。宿主只接受服务端保存的结果行。',
    '可用选项：days 为 "7" 或 "30"，category 为 "全部" / "发票" / "支付" / "物流"。工具和 Query 必须使用同一组初始值；未按用户限定范围时默认近 7 天、全部。',
    QUERY_PROGRAM,
  ].join('\n')
}

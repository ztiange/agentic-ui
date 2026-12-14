export const quotesOpenUIProgram = `$symbols = ["上证指数", "深证成指", "创业板指"]
data = Query("quotes_openui_query", { symbols: $symbols })
metrics = @Each(data.quotes, "quote", MetricIndicatorInline("" + quote.changePct + "%", quote.name))
chart = BarChart(data.quotes.name, [Series("涨跌幅 %", data.quotes.changePct)])
comparison = Table([Col("标的", data.quotes.name), Col("价格", data.quotes.price), Col("涨跌幅 %", data.quotes.changePct), Col("更新时间", data.quotes.tradedAt)])
root = Stack([Card([InlineHeader("行情快照", data.asOf + " · " + data.source), Stack([metrics], "row", "m", "start", "start", true), chart, comparison])])`

export function quotesOpenUIPrompt(mode: 'chat' | 'demo') {
  return [
    mode === 'chat'
      ? '调用 quotes_openui_query 时同时提交 symbols 和完整 card 程序，只调用一次。最终回答不要再用 Markdown 表格复述数据。'
      : '按用户点名的标的生成一张行情卡片，只输出完整 openui-lang 程序。',
    '程序必须恰好包含一次 Query("quotes_openui_query", ...)，symbols 必须与工具入参一致。没有点名时使用默认三大指数。',
    '可切换指标、比较表和涨跌幅图，可调整标题、组件与顺序。缺失项保持为空，不得补零；数据只能来自 data 属性。',
    quotesOpenUIProgram,
  ].join('\n')
}

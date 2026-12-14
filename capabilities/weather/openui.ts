export const weatherOpenUIProgram = `$city = "上海"
$days = "7"
data = Query("weather_openui_query", { city: $city, days: $days })
dayFilter = Select("days", [SelectItem("1", "今天"), SelectItem("3", "近 3 天"), SelectItem("5", "近 5 天"), SelectItem("7", "近 7 天")], "预报范围", {}, $days)
count = Stack([MetricIndicatorInline("" + @Count(data.days), "天预报")])
trend = LineChart(data.days.date, [Series("最高温 °C", data.days.high), Series("最低温 °C", data.days.low)])
forecast = Table([Col("日期", data.days.date), Col("天气", data.days.condition), Col("最低", data.days.low), Col("最高", data.days.high), Col("降水 %", data.days.rain)])
root = Stack([Card([InlineHeader("天气预报", data.city + " · " + data.source), count, dayFilter, trend, forecast])])`

export function weatherOpenUIPrompt(mode: 'chat' | 'demo') {
  return [
    mode === 'chat'
      ? '以下仅是已经选择 weather_openui_query 后的程序生成规则，不作为选择本工具的依据。调用时同时提交 city、days 和完整 card 程序，只调用一次。最终回答不要再用 Markdown 表格复述数据。'
      : '按用户对城市和天数的要求生成一张天气预报卡片，只输出完整 openui-lang 程序。',
    '程序必须恰好包含一次 Query("weather_openui_query", ...)。city 和 days 必须与工具入参一致；days 只能是 1、3、5、7，默认 7。',
    '可组合指标、表格和温度趋势图，可调整标题、组件与顺序。数据只能来自 data 属性，不得写死温度或降水概率。',
    weatherOpenUIProgram,
  ].join('\n')
}

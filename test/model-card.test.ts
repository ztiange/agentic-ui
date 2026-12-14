import test from 'node:test'
import assert from 'node:assert/strict'
import { extractProgram } from '../workspace/model.ts'

test('extractProgram 剥掉 markdown 围栏，保留 openui-lang 程序', () => {
  const program = '$days = 30\n$cat = "发票"\ndata = Query("tickets_query", { days: $days, category: $cat })\nroot = QueryCard("发票工单", [Filters($days, $cat), TicketTable(data.rows, @OpenTicket("T-1001"))])'
  assert.equal(extractProgram('```openui\n' + program + '\n```'), program)
  assert.equal(extractProgram('```\n' + program + '\n```'), program)
  assert.equal(extractProgram('好的，这是查询卡片：\n```openui-lang\n' + program + '\n```\n希望有帮助'), program)
})

test('extractProgram 对裸程序只做首尾清理', () => {
  assert.equal(extractProgram('\n  $days = 7\nroot = QueryCard("待处理工单", [])  \n'), '$days = 7\nroot = QueryCard("待处理工单", [])')
})

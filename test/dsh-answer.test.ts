import assert from 'node:assert/strict'
import test from 'node:test'
import { answerToolArgs } from '../workspace/dsh/src/client/answer.ts'
import { QUERY_PROGRAM } from '../capabilities/ticket-query/prompt.ts'
import { ticketFilters } from '../capabilities/ticket-query/capability.ts'
import { programFromArgs } from '../src/openui/program.ts'

const ticketAnswerArgs = (answer: Step, steps: ReturnType<typeof snapshot>, groupPart: string | undefined, answerStep: number | null | undefined) =>
  answerToolArgs(answer, steps, groupPart, answerStep)?.argsRaw
const ticketAnswerProgram = (argsRaw: string | undefined) =>
  argsRaw ? programFromArgs(argsRaw, 'tickets_query', ticketFilters) : null

type Step = Parameters<typeof answerToolArgs>[0]
const response = { turn: 1, step: 2, status: 'settled', blocks: [{ kind: 'text', text: '| 工单号 | 标题 |' }] }
const query = (card: string | undefined, step = 1) => ({
  turn: 1, step, status: 'settled',
  blocks: [{ kind: 'tool-call', callId: `call-${step}`, name: 'tickets_query', argsRaw: JSON.stringify({ card }) }],
})
const snapshot = (...steps: Step[]) => steps.map(data => ({
  step: data.step,
  data: { get: (key: 'assistant-step') => key === 'assistant-step' ? data : undefined },
}))

test('DSH 最终回答从同轮工具步读取程序，不要求工具组先展开或渲染', () => {
  const first = query(QUERY_PROGRAM)
  const steps = snapshot(first, response)
  assert.equal(ticketAnswerProgram(ticketAnswerArgs(response, steps, 'response', 2)), QUERY_PROGRAM)
  assert.equal(ticketAnswerProgram(ticketAnswerArgs(response, steps, undefined, 2)), QUERY_PROGRAM)
  assert.equal(answerToolArgs(response, steps, 'response', 2)?.callId, 'call-1')
  assert.equal(ticketAnswerArgs(first, steps, 'response', 2), undefined)
  assert.equal(ticketAnswerArgs(first, steps, 'reasoning', 2), undefined)
  assert.equal(ticketAnswerArgs(response, steps, 'reasoning', 2), undefined)
})

test('DSH 同轮多次查询只展示最后一份结果，无新程序不复用旧条件', () => {
  const latest = QUERY_PROGRAM.replace('$days = 7', '$days = 30')
  const answer = { ...response, step: 3 }
  for (const program of [latest, undefined]) {
    const steps = snapshot(query(QUERY_PROGRAM), query(program, 2), answer)
    assert.equal(ticketAnswerProgram(ticketAnswerArgs(answer, steps, 'response', 3)), program ?? null)
  }
})

test('DSH 不跨轮或会话借用卡片，普通文字、图片、混合工具和中断仍使用原生渲染', () => {
  const first = query(QUERY_PROGRAM)
  const steps = snapshot(first, response)
  assert.equal(ticketAnswerArgs({ ...response, turn: 2 }, steps, 'response', 2), undefined)
  assert.equal(ticketAnswerArgs(response, snapshot(response), 'response', 2), undefined)
  assert.equal(ticketAnswerArgs({ ...response, status: 'interrupted' }, steps, 'response', 2), undefined)
  assert.equal(ticketAnswerArgs({ ...response, blocks: [{ kind: 'image' }] }, steps, 'response', 2), undefined)
  const mixed = { ...first, blocks: [...first.blocks, { kind: 'tool-call', name: 'weather_query' }] }
  assert.equal(ticketAnswerArgs(response, snapshot(mixed, response), 'response', 2), undefined)
})

test('DSH 不用损坏、缺失或非工单查询的程序覆盖原文', () => {
  for (const args of [undefined, '{', 'null', '{}', '{"card":3}', '{"card":" "}',
    JSON.stringify({ card: 'root = QueryCard(' }),
    JSON.stringify({ card: QUERY_PROGRAM.replace('tickets_query', 'ticket_open') }),
    JSON.stringify({ card: QUERY_PROGRAM + '\nwrite = Mutation("ticket_open", {})' }),
  ]) assert.equal(ticketAnswerProgram(args), null)
})

test('程序校验拒绝伪造数据、脱节筛选与定时重查，改名后的变量仍可绑定', () => {
  for (const card of [
    QUERY_PROGRAM.replace('data.rows', '[]'),
    QUERY_PROGRAM.replace('days: $days', 'days: 7'),
    QUERY_PROGRAM.replace('days: $days', 'days: $cat'),
    QUERY_PROGRAM.replace('$days = "30"', '$days = "50"'),
    QUERY_PROGRAM.replace('category: $category })', 'category: $category }, {}, 1)'),
  ]) assert.equal(programFromArgs(JSON.stringify({ card }), 'tickets_query', ticketFilters), null)
  assert.equal(programFromArgs(JSON.stringify({ days: 30, card: QUERY_PROGRAM }), 'tickets_query', ticketFilters), QUERY_PROGRAM)
  const renamed = QUERY_PROGRAM.replaceAll('$days', '$range').replaceAll('$cat', '$type')
  assert.equal(programFromArgs(JSON.stringify({ days: 30, category: '发票', card: renamed }), 'tickets_query', ticketFilters), renamed)
})

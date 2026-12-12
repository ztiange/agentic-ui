// @ts-check
/**
 * tickets 域的开发运行入口：按契约把这份测试夹具域跑成一个真的 http 服务。
 *
 * 用的是测试宿主（内存端口 + node http），所以进程退出即丢数据 —— 它的用途是让人用 curl
 * 把协议走一遍，并看到从登记派生出来的工具面与推给 UI 的事件，不是长期运行的服务。
 *
 *   node test/fixtures/tickets/run.mjs                 # 起在 127.0.0.1:7801
 *   node test/fixtures/tickets/run.mjs --port 7900
 *   node test/fixtures/tickets/run.mjs --demo          # 起完自动走一遍完整流程
 *
 * `/dev/*` 不在框架契约里：它只是把「模型侧调工具」也变成可 curl 的，用来模拟助手打开界面、
 * 推草稿。正式宿主（DSH 适配器）不提供这个端点。框架本身一行没改。
 */
import { readFile } from 'node:fs/promises'
import { createAgenticHost } from '../../../src/index.mjs'
import { createTestHostPort } from '../../../src/testing/host.mjs'
import { createHelloDomain } from './adapter.mjs'
import { SURFACES } from './registry.mjs'

/** @typedef {{ port: number, workspace: string, demo: boolean }} Options */

/** @type {Options} */
const options = { port: 7801, workspace: '/tmp/hello-workspace', demo: false }
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === '--demo') {
    options.demo = true
  } else if (arg === '--port') {
    index += 1
    options.port = Number(argv[index])
    if (!Number.isInteger(options.port) || options.port <= 0 || options.port > 65535) {
      console.error('--port 需要 1-65535 的整数')
      process.exit(2)
    }
  } else if (arg === '--workspace') {
    index += 1
    options.workspace = String(argv[index] ?? '')
  } else if (arg === '--help' || arg === '-h') {
    console.log('用法：node test/fixtures/tickets/run.mjs [--port 7801] [--workspace /tmp/hello-workspace] [--demo]')
    process.exit(0)
  } else {
    console.error(`未知参数：${arg}（--help 看用法）`)
    process.exit(2)
  }
}

const domain = createHelloDomain()
const port = createTestHostPort()

const host = createAgenticHost({
  registry: SURFACES,
  adapter: domain.adapter,
  host: port,
  workspace: options.workspace,
  onEvent: (event) => {
    const { kind, at, ...rest } = event
    console.log(`[event] ${String(kind)} ${JSON.stringify(rest)}`)
  },
})

await host.ready
const dispose = host.mount()

// ───────────── dev 端点：让「模型调工具」也能用 curl 驱动 ─────────────

port.http.route('/dev', async (req, res) => {
  try {
    const url = new URL(String(req.url ?? '/'), 'http://localhost')
    const rest = url.pathname.replace(/^\/dev\/?/, '')
    const method = String(req.method ?? 'GET').toUpperCase()
    if (method === 'GET' && rest === 'tools') {
      send(res, 200, {
        ok: true,
        tools: [...port.inspect.tools.keys()],
        restricted: port.inspect.restricted(),
      })
      return
    }
    if (method === 'POST' && rest === 'tool') {
      const body = await readJson(req)
      const name = typeof body.name === 'string' ? body.name : ''
      if (name === '') throw new Error('缺少 name')
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : null
      const result = await port.callTool(name, body.args ?? {}, sessionId)
      send(res, 200, { ok: true, result })
      return
    }
    send(res, 404, { ok: false, code: 'unknown-route', message: `dev 端点没有 ${url.pathname}` })
  } catch (error) {
    send(res, 400, { ok: false, code: 'dev-error', message: String(/** @type {any} */ (error)?.message ?? error) })
  }
})

const { url, close } = await port.listen(options.port)

// ───────────── 样例壳：静态页，由同一个 dev server 托管 ─────────────

const UI_DIR = new URL('./ui/', import.meta.url)
const MIME = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
})

port.http.route('/ui', async (req, res) => {
  const requestUrl = new URL(String(req.url ?? '/'), 'http://localhost')
  let rest = requestUrl.pathname.replace(/^\/ui\/?/, '')
  if (rest === '' || rest.endsWith('/')) rest += 'index.html'
  const file = new URL(rest, UI_DIR)
  // 目录穿越：解析后的路径必须还在 ui/ 里
  if (!file.pathname.startsWith(UI_DIR.pathname)) {
    send(res, 404, { ok: false, code: 'not-found', message: `没有 ${requestUrl.pathname}` })
    return
  }
  try {
    const buffer = await readFile(file)
    const ext = file.pathname.slice(file.pathname.lastIndexOf('.'))
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    res.end(buffer)
  } catch {
    send(res, 404, { ok: false, code: 'not-found', message: `没有 ${requestUrl.pathname}` })
  }
})

console.log(`
tickets 域已在 ${url} 运行（协议 v2，前缀 /agentic）
  命名空间   hello
  工具面     ${host.toolSpecs().map((spec) => spec.name).join(', ')}
  样例任务   ${domain.sample.taskId} · 工单 T-1001「发票抬头填错」
             ${domain.sample.otherTaskId} · 工单 T-1002「差旅补贴标准咨询」
  dev 端点   GET  /dev/tools
             POST /dev/tool  { name, args?, sessionId? }   ← 模拟模型调工具（仅样例域）
  样例壳     ${url}/ui/                                   ← 直接用浏览器打开

手工走一遍（另开终端）：
  curl -s ${url}/agentic/status | python3 -m json.tool
  curl -s ${url}/agentic/surfaces | python3 -m json.tool
  curl -s -X POST ${url}/agentic/select -H 'content-type: application/json' -d '{"taskId":"${domain.sample.taskId}"}'
  curl -s -X POST ${url}/dev/tool -H 'content-type: application/json' -d '{"name":"hello_ui_ticket_triage","sessionId":"<上一步的 sessionId>"}'
  curl -N ${url}/agentic/events        # 另开一个窗口，看 navigate / proposal / task-changed

Ctrl-C 退出（内存数据不落盘）。
`)

let closed = false
async function shutdown() {
  if (closed) return
  closed = true
  await dispose()
  await close()
  process.exit(0)
}
process.on('SIGINT', () => {
  void shutdown()
})
process.on('SIGTERM', () => {
  void shutdown()
})

if (options.demo) {
  await runDemo(url)
}

// ───────────── demo：把契约主流程走一遍 ─────────────

/**
 * 走一遍：握手 → 登记 → 选中任务 → 打开（只导航）→ 回执 → 推草稿 → 采用 → 落锤两段式 → 已办结。
 * @param {string} base
 */
async function runDemo(base) {
  /** @type {(text: string) => void} */
  const step = (text) => console.log(`\n▸ ${text}`)

  step('握手：GET /agentic/status')
  const status = await call(base, '/agentic/status')
  expectOk(status, 200)
  console.log(`  protocolVersion=${status.body.protocolVersion}  ready=${status.body.ready}  surfaceCount=${status.body.surfaceCount}`)

  step('登记：GET /agentic/surfaces')
  const surfaces = await call(base, '/agentic/surfaces')
  expectOk(surfaces, 200)
  for (const surface of surfaces.body.surfaces) {
    console.log(`  ${surface.id.padEnd(16)} ${surface.scope.padEnd(7)} ${surface.draft === null ? '只导航' : '可带草稿'}  ${surface.title}`)
  }

  step(`选中任务：POST /agentic/select { taskId: "${domain.sample.taskId}" }`)
  const selected = await call(base, '/agentic/select', { method: 'POST', body: { taskId: domain.sample.taskId } })
  expectOk(selected, 200)
  const sessionId = selected.body.sessionId
  console.log(`  sessionId=${sessionId}  created=${selected.body.created}  办理对象=${selected.body.detail.target?.type} ${selected.body.detail.target?.id}`)

  step('打开分诊面（模拟模型调界面工具：只导航，零业务写）')
  const opened = await call(base, '/dev/tool', {
    method: 'POST',
    body: { name: 'hello_ui_ticket_triage', sessionId },
  })
  const command = expectTool(opened)
  console.log(`  commandId=${command.commandId}  target=${JSON.stringify(command.target)}`)

  step('UI 回执：POST /agentic/navigate/ack')
  const acked = await call(base, '/agentic/navigate/ack', {
    method: 'POST',
    body: { commandId: command.commandId, status: 'applied' },
  })
  expectOk(acked, 200)
  console.log(`  status=${acked.body.status}`)

  step('推草稿（只进界面本地状态，仍零业务写）')
  const proposed = await call(base, '/dev/tool', {
    method: 'POST',
    body: { name: 'hello_ui_ticket_triage', sessionId, args: { draft: domain.sample.proposal.draft } },
  })
  const proposal = expectTool(proposed)
  console.log(`  proposalId=${proposal.proposalId}  payload=${JSON.stringify(proposal.payload)}`)

  step('人采用提案：POST /agentic/proposals/settle')
  const settled = await call(base, '/agentic/proposals/settle', {
    method: 'POST',
    body: { sessionId, proposalId: proposal.proposalId, outcome: 'accepted' },
  })
  expectOk(settled, 200)
  console.log('  ok（只记账，不写业务）')

  const confirmBody = {
    sessionId,
    taskId: domain.sample.taskId,
    action: domain.sample.confirm.action,
    input: domain.sample.confirm.input,
  }

  step('落锤第一段：POST /agentic/confirm（不带句柄）')
  const first = await call(base, '/agentic/confirm', { method: 'POST', body: confirmBody })
  expectOk(first, 200)
  const confirmation = first.body.confirmation
  console.log(`  needConfirmation=true  confirmationId=${confirmation.confirmationId}`)
  console.log(`  摘要=${JSON.stringify(confirmation.summary)}`)
  console.log('  响应里没有后端凭据：框架摘掉了它，只给一次性句柄')

  step('落锤第二段：带句柄重试')
  const second = await call(base, '/agentic/confirm', {
    method: 'POST',
    body: { ...confirmBody, confirmationId: confirmation.confirmationId },
  })
  expectOk(second, 200)
  console.log(`  ok=true  action=${second.body.action}  data=${JSON.stringify(second.body.data)}`)

  step('再确认一次：后端裁决优先（任务已办结）')
  const third = await call(base, '/agentic/confirm', {
    method: 'POST',
    body: { ...confirmBody, confirmationId: confirmation.confirmationId },
  })
  console.log(`  ${third.status} ${third.body.code}：${third.body.message}`)

  step('任务详情已刷新：GET /agentic/tasks/' + encodeURIComponent(domain.sample.taskId))
  const detail = await call(base, `/agentic/tasks/${encodeURIComponent(domain.sample.taskId)}`)
  expectOk(detail, 200)
  console.log(`  status=${detail.body.detail.task.status}  actions=${JSON.stringify(/** @type {any[]} */ (detail.body.detail.actions).map((item) => item.action))}  facts.version=${detail.body.detail.facts.version ?? '(无)'}`)

  console.log('\ndemo 结束：服务仍在运行，事件与工具面可继续用 curl 观察。')
}

/**
 * @param {string} base
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [init]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(base, path, init = {}) {
  const response = await fetch(new URL(path, base), {
    method: init.method ?? 'GET',
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await response.text()
  /** @type {any} */
  let body = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      body = { raw: text }
    }
  }
  return { status: response.status, body }
}

/**
 * @param {{ status: number, body: any }} response
 * @param {number} status
 */
function expectOk(response, status) {
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${JSON.stringify(response.body)}`)
  }
  return response.body
}

/**
 * 工具调用与 HTTP 路由是两条路：工具失败时仍回 200，失败写在 `result.status` 里。
 * @param {{ status: number, body: any }} response
 * @returns {any}
 */
function expectTool(response) {
  expectOk(response, 200)
  const result = response.body?.result
  if (result?.status !== 'ok') {
    throw new Error(`工具调用失败：${JSON.stringify(result)}`)
  }
  return result.data
}

/**
 * @param {any} res
 * @param {number} status
 * @param {unknown} payload
 */
function send(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

/**
 * @param {any} req
 * @returns {Promise<Record<string, any>>}
 */
async function readJson(req) {
  /** @type {Buffer[]} */
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求体必须是 JSON 对象')
  }
  return parsed
}

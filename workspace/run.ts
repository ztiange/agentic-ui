/**
 * workspace 的运行入口：一个进程，从清单加载的页面能力，一份共享渲染层。
 *
 * 演示的链还是三跳：
 *
 *   1. 会话：`POST /dev/session` 由开发宿主创建一条会话；
 *   2. 工具：助手调 `greet_ui_hello_world` / `greet_ui_market_quotes`（示例里由 `/dev/tool` 代替模型按下）；
 *   3. 事件：框架发 `navigate`，壳按 view 查表画出页面并回 `ack`。
 *
 *   node workspace/run.ts            # 起在 127.0.0.1:7802
 *   node workspace/run.ts --port 7900
 *
 * 能力由 enabled.json 声明。启动前编译静态壳使用的 React 组件。
 * `/dev/*` 不在框架契约里，只是把「模型侧调工具」也变成可 curl 的；正式宿主不提供。
 */
import { PROTOCOL_VERSION, createRuntime } from '../src/index.ts'
import { createTestHostPort } from '../src/testing/host.ts'
import { randomUUID } from 'node:crypto'
import { NAMESPACE, createDemoDomain } from './compose.ts'
import { mountTasks } from './tasks.ts'
import { buildWorkspace } from './build.ts'
import { serveExamples } from './static.ts'
import { generateCardProgram, modelConfigured } from './model.ts'
import { programFromArgs, queryArgsOfProgram } from '../src/openui/program.ts'

const options = { port: 7802, workspace: '/tmp/agenticui-workspace' }
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === '--port') {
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
    console.log('用法：node workspace/run.ts [--port 7802] [--workspace /tmp/agenticui-workspace]')
    process.exit(0)
  } else {
    console.error(`未知参数：${arg}（--help 看用法）`)
    process.exit(2)
  }
}

const registry = await buildWorkspace()
const textSessions = new Set<string>()
const turnContexts = new Map<string, string>()
const domain = createDemoDomain()
const port = createTestHostPort({
  policyFor: id => ({ tools: textSessions.has(id) ? queries : 'all', interactiveAnswers: !textSessions.has(id) }),
})

const host = createRuntime({
  workspace: options.workspace,
  ...domain,
  host: port,
  onEvent: (event) => {
    console.log('[event] ' + event.kind)
  },
})

const queries = host.toolSpecs().filter(tool => tool.kind === 'read').map(tool => tool.name)
const dispose = host.mount()
const navigation = mountTasks(port, host, domain)

// ───────────── dev 端点：让「模型调工具」也能用 curl 驱动 ─────────────

port.http.route('/dev', async (req, res) => {
  try {
    const url = new URL(String(req.url ?? '/'), 'http://localhost')
    const rest = url.pathname.replace(/^\/dev\/?/, '')
    const method = String(req.method ?? 'GET').toUpperCase()
    if (method === 'POST' && rest === 'session') {
      const { sessionId } = await host.openFree({ context: {}, skills: [],
        tools: url.searchParams.get('mode') === 'text' ? queries : host.toolSpecs().map(spec => spec.name) })
      if (url.searchParams.get('mode') === 'text') textSessions.add(sessionId)
      send(res, 200, { ok: true, sessionId })
      return
    }
    if (method === 'GET' && rest === 'tools') {
      const sessionId = url.searchParams.get('sessionId') ?? ''
      const specs = host.toolSpecs(sessionId)
      send(res, 200, { ok: true, tools: specs.map(spec => spec.name), specs, selection: host.selectionOf(sessionId) })
      return
    }
    if (method === 'GET' && rest === 'context') {
      // 没模型时也能看「模型下一轮会看到什么」：把 prompt 段按 order 拼起来（空段省略）。
      // 观察不消费：选中段用只读快照（`selectionSectionOf`），不能借调试把待发选中清掉。
      const sessionId = url.searchParams.get('sessionId')
      const messageId = url.searchParams.get('messageId') ?? undefined
      const context = { sessionId, ...(messageId ? { messageId } : {}) }
      const sections = host
        .promptSections()
        .map((section) => ({
          name: section.name,
          order: section.order,
          text: section.name.endsWith(':selection-context')
            ? host.selectionSectionOf(sessionId)
            : section.text(context),
        }))
        .filter((section) => section.text !== '')
        .sort((left, right) => left.order - right.order)
      send(res, 200, {
        ok: true, sessionId, ...(messageId ? { messageId } : {}),
        sections, text: sections.map((section) => section.text).join('\n\n'),
      })
      return
    }
    if (method === 'POST' && rest === 'send') {
      const body = await readJson(req)
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      if (!port.inspect.sessions.has(sessionId)) throw new Error('未知会话')
      const messageId = typeof body.messageId === 'string' && body.messageId.trim()
        ? body.messageId.trim() : randomUUID()
      const capture = await host.captureFormForMessage(sessionId, messageId, {
        mode: body.mode === 'reference' ? 'reference' : 'send',
      })
      turnContexts.set(sessionId, messageId)
      send(res, 200, { ok: true, sessionId, messageId, capture })
      return
    }
    if (method === 'POST' && rest === 'prompt') {
      const body = await readJson(req)
      const { sessionId } = body
      if (!port.inspect.sessions.has(sessionId)) throw new Error('未知会话')
      const messageId = typeof body.messageId === 'string' && body.messageId.trim()
        ? body.messageId.trim() : randomUUID()
      const text = await host.preparePrompt({ sessionId, messageId })
      turnContexts.set(sessionId, messageId)
      send(res, 200, { ok: true, sessionId, messageId, text })
      return
    }
    if (method === 'POST' && rest === 'tool') {
      const body = await readJson(req)
      const name = typeof body.name === 'string' ? body.name : ''
      const callId = typeof body.callId === 'string' ? body.callId : undefined
      if (name === '') throw new Error('缺少 name')
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : null
      const explicit = typeof body.contextRef === 'string' && body.contextRef.trim()
        ? body.contextRef.trim()
        : typeof body.messageId === 'string' && body.messageId.trim() ? body.messageId.trim() : undefined
      const contextRef = explicit ?? (sessionId ? turnContexts.get(sessionId) : undefined)
      send(res, 200, {
        ok: true,
        result: await port.callTool(name, body.args ?? {}, sessionId, callId, contextRef),
      })
      return
    }
    if (method === 'GET' && rest === 'model') {
      send(res, 200, { ok: true, configured: modelConfigured() })
      return
    }
    if (method === 'POST' && rest === 'generate') {
      const body = await readJson(req)
      const question = typeof body.question === 'string' ? body.question.trim() : ''
      if (question === '') throw new Error('缺少 question')
      if (!port.inspect.sessions.has(body.sessionId)) throw new Error('未知会话')
      const prompt = host.answerPrompt(body.sessionId, body.tool, 'demo')
      if (!prompt) throw new Error('当前会话无法使用该回答扩展')
      const generated = await generateCardProgram(question, prompt)
      const tool = registry.applications
        .flatMap(application => application.capabilities)
        .flatMap(capability => capability.tools)
        .find(item => item.id === body.tool)
      const program = tool
        ? programFromArgs(
            JSON.stringify({ card: generated.program }),
            tool.id,
            tool.surface?.filters,
          )
        : null
      const args = program ? queryArgsOfProgram(program, body.tool) : null
      if (!program || !args) throw new Error('模型没有生成可通过校验的查询程序')
      send(res, 200, { ok: true, ...generated, program, args })
      return
    }
    send(res, 404, { ok: false, code: 'unknown-route', message: `dev 端点没有 ${url.pathname}` })
  } catch (error) {
    send(res, 400, { ok: false, code: 'dev-error', message: String( (error as any)?.message ?? error) })
  }
})

// ───────────── 壳：托管静态页与组件包，入口用 302 指过去 ─────────────

port.http.route('/examples', serveExamples)
redirect(port, '/ui', '/examples/workspace/ui/index.html')
redirect(port, '/live-ui', '/examples/workspace/ui/live.html')

const { url, close } = await port.listen(options.port)

console.log(`
workspace 已在 ${url} 运行（协议 v${PROTOCOL_VERSION}，前缀 /agentic）
  命名空间   ${NAMESPACE}
  页面       ${host.surfaces.map(surface => surface.id).join(', ')}
  工具       ${host.toolSpecs().map((spec) => spec.name).join(', ')}
  dev 端点   POST /dev/session?mode=visual|text          ← 新建演示会话
             GET  /dev/tools?sessionId=<id>
             GET  /dev/context?sessionId=<id>             ← 看模型下一轮会看到的 prompt 段
             POST /dev/send { sessionId, messageId? }     ← 发送消息前捕获当前表单快照
             POST /dev/prompt { sessionId, messageId? }   ← 模拟下一轮并消费引用
             POST /dev/tool  { name, args?, sessionId }   ← 模拟模型调工具（仅示例）
             GET  /dev/model                              ← 真实模型是否已配置密钥
             POST /dev/generate { question, sessionId, tool }  ← 真实模型按回答扩展提示词生成程序
  壳         ${url}/ui/      ← 开发页，可切换会话、编辑参数、预览提示词
             ${url}/live-ui/?sessionId=<id> ← 当前会话的独立视图

手工走一遍（另开终端）：
  curl -s ${url}/agentic/status | python3 -m json.tool
  curl -s -X POST ${url}/dev/session
  curl -N '${url}/agentic/events?sessionId=<sessionId>&protocol=${PROTOCOL_VERSION}'        # 另开一个窗口，看 navigate / selection-changed 事件
  curl -s -X POST ${url}/dev/tool -H 'content-type: application/json' -d '{"name":"greet_ui_files_browse","sessionId":"<上一步的 sessionId>"}'
  curl -s -X POST ${url}/agentic/selection -H 'content-type: application/json' -d '{"sessionId":"<同上>","surface":"files.browse","items":[{"id":"<绝对路径>","label":"<相对路径>"}]}'
  curl -s '${url}/dev/context?sessionId=<同上>' | python3 -m json.tool   # 选中应出现在 prompt 段里

Ctrl-C 退出（内存数据不落盘；选中也只是待发附件：随下一条 prompt 带入一次即清，刷新开发页创建新会话）。
`)

let closed = false
async function shutdown() {
  if (closed) return
  closed = true
  navigation?.dispose()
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

/** 只需要路由能力的宿主端口：避免把测试端口的整个推断类型拖进 JSDoc。 */
export type RoutablePort = { http: { route: (prefix: string, handler: (req: any, res: any) => Promise<void>) => () => void } }


/**
 * 入口 302：页面里的相对 import 会继续落在 /examples 下，静态资源只走那一个前缀。
 */
function redirect(testPort: RoutablePort, from: string, to: string) {
  testPort.http.route(from, async (req: any, res: any) => {
    const query = new URL(req.url, 'http://localhost').search
    res.writeHead(302, { location: to + query, 'cache-control': 'no-store' })
    res.end()
  })
}

function send(res: any, status: number, payload: unknown) {
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function readJson(req: any): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求体必须是 JSON 对象')
  }
  return parsed
}

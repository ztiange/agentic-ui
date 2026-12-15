/**
 * workspace 的 DSH 宿主插件：把框架的 UIHostPort 四端口接到 DSH 上，让**真模型**在**真会话**里调 UI 工具。
 *
 * 与 `workspace/run.ts` 的差别只有一处：那里是测试宿主，模型那一跳由 `/dev/tool` 按钮代替；
 * 这里宿主是 DSH，工具由模型自己决定调。框架与业务能力一字未改。
 *
 * workspace/compose.ts 装配清单里的应用，DSH 业务插件通过 agenticUI 服务登记额外应用。
 *
 * 三处形状差必须由本文件兜住：
 *
 * 1. 框架在 `mount()` 时**一次性**调 `tools.restrict` / `prompt.register`；DSH 的工具白名单与带会话的
 *    prompt 段只能在 agent 作用域里挂 —— 这里先记下，等 `agent/created` 再按会话挂。
 * 2. 框架工具的失败返回多一个 `code` 键，而 DSH 的 `output.schema` 是封闭对象 —— 声明里把它算进去。
 * 3. 框架的 `http.route` 要拿到原始 req/res（它自己读请求体、自己写 SSE 帧），DSH 的 prefix 路由正好给原始的。
 */
import { randomUUID } from 'node:crypto'
import { mountTasks } from '../tasks.ts'
import { collectApplications } from '../../src/runtime/catalog.ts'
import { createRuntime } from '../../src/index.ts'
import { FORM_TOOLS } from '../../src/form/types.ts'
import { createDemoDomain } from '../compose.ts'
import { serveExamples } from '../static.ts'
import { readJsonBody } from '../../src/http.ts'

export const name = 'agenticui-workspace'
/** 缺一个都不激活：没有 Web 组合就没有 HTTP 面，也就没有这个插件。 */
export const inject = ['tools', 'systemPrompt', 'webServer', 'connection']

/** 框架工具的返回形状：成功带 data，失败带 message 与 code。 */
const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string' },
    data: { type: 'object', additionalProperties: true },
    message: { type: 'string' },
    code: { type: 'string' },
  },
  required: ['status'],
}

const render = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]

/**
 * @param {Record<string, any>} ctx
 */
export function apply(ctx) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('agenticui-workspace') : console
  // 单个已认证操作员。只有由服务端创建的工作台和主题会话能加入。
  const state = {
    routes: new Map(), policies: new Map(), tools: [], allowed: () => [], sections: [],
    formContextBySession: new Map(),
  }
  const sessions = new Map()
  const port = createDshHostPort(ctx, state)
  const domain = createDemoDomain()
  port.session.create = ({ title, profile }) => createDemoSession(ctx, logger, state, 'scoped', profile.tools, title)
  // Cordis 先激活基础插件，再激活依赖它的业务包。第一次通过认证的请求才固定工具清单。
  function checkApplications(applications) {
    const catalog = collectApplications(applications)
    if (catalog.tools.has('open_pending_tasks')) throw new Error('open_pending_tasks 是工作台保留工具')
  }
  checkApplications(domain.applications)
  const external = new Set()
  let host, navigation, dispose, queries
  let stopped = false
  ctx.provide('agenticUI', {
    registerApplication(application) {
      if (host || stopped) throw new Error('工作台已启动，变更应用后请重启 DSH')
      checkApplications([...domain.applications, ...external, application])
      external.add(application)
      return () => {
        if (external.delete(application) && host) shutdown()
      }
    },
  })

  function start() {
    if (host) return
    host = createRuntime({
      ...domain, applications: [...domain.applications, ...external],
      workspace: process.env.AGENTICUI_WORKSPACE ?? '/tmp/agenticui-workspace',
      host: port,
      onEvent: event => logger?.info?.(`[agentic] ${String(event.kind)}`),
    })
    queries = host.toolSpecs().filter(tool => tool.kind === 'read').map(tool => tool.name)
    dispose = host.mount()
    navigation = mountTasks(port, host, domain)
  }
  function shutdown() {
    if (stopped) return
    stopped = true
    state.policies.clear()
    sessions.clear()
    state.formContextBySession.clear()
    navigation?.dispose()
    void dispose?.()
  }
  ctx.effect(() => shutdown, 'agenticui: agentic host')

  function unavailable(res) {
    return sendJson(res, 503, { ok: false, message: '应用配置已变化，请重启 DSH' })
  }
  for (const path of ['/agentic', '/agentic-tasks']) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix', path,
      handler(req, res) {
        if ((!host || stopped) && rejectUntrusted(ctx, req, res)) return
        if (stopped) return unavailable(res)
        start()
        const handle = state.routes.get(path)
        if (!handle) return sendJson(res, 404, { ok: false })
        return handle(req, res)
      },
    }), 'agenticui: route ' + path)
  }

  // 两个入口各自合并并发创建。模式由宿主解释，客户端不能传工具清单。
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/agentic-workspace/session',
    async handler(req, res) {
      if (rejectUntrusted(ctx, req, res)) return
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname !== '/agentic-workspace/session') {
        return sendJson(res, 404, { ok: false, message: '未知路径' })
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, message: '只接受 POST 请求' })
      const mode = url.searchParams.get('mode') ?? 'visual'
      if (mode !== 'visual' && mode !== 'text') return sendJson(res, 400, { ok: false, message: '未知会话模式' })
      if (stopped) return unavailable(res)
      try {
        start()
        if (!sessions.has(mode)) {
          const pending = createDemoSession(ctx, logger, state, mode, queries).catch(error => {
            sessions.delete(mode)
            throw error
          })
          sessions.set(mode, pending)
        }
        const sessionId = await sessions.get(mode)
        sendJson(res, 200, { ok: true, sessionId, tools: state.allowed(sessionId), hasTasks: mode === 'visual' && !!navigation })
      } catch (error) {
        logger?.warn?.(`agenticui: ${String(error?.message ?? error)}`)
        sendJson(res, 503, { ok: false, message: '演示会话创建失败，请稍后重试' })
      }
    },
  }), 'agenticui: demo session')

  // 切回或重连后恢复待发附件，不重放导航，不消费提示词。
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/agentic-workspace/selection',
    handler(req, res) {
      if (rejectUntrusted(ctx, req, res)) return
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname !== '/agentic-workspace/selection') return sendJson(res, 404, { ok: false })
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false })
      const id = url.searchParams.get('sessionId')
      if (!state.policies.has(id)) return sendJson(res, 403, { ok: false, message: '未授权的会话' })
      sendJson(res, 200, { ok: true, sessionId: id, selection: host.selectionOf(id) })
    },
  }), 'agenticui: pending selection')

  // 会话内回答扩展的数据通道：与开发页 /dev/tool 同形，
  // 但走 DSH 的 Host/Origin + 浏览器认证栅栏，且只放行会话授权内的工具。
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/agentic-workspace/query',
    async handler(req, res) {
      if (rejectUntrusted(ctx, req, res)) return
      if (new URL(req.url, 'http://localhost').pathname !== '/agentic-workspace/query') return sendJson(res, 404, { ok: false })
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, message: '只接受 POST 请求' })
      if (stopped) return unavailable(res)
      try {
        start()
        const body = await readJsonBody(req)
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        const name = typeof body.name === 'string' ? body.name : ''
        if (!state.policies.get(sessionId)?.interactiveAnswers) return sendJson(res, 403, { ok: false, message: '未授权的会话' })
        const spec = host.toolSpecs(sessionId).find(item => item.name === name)
        if (!spec) return sendJson(res, 403, { ok: false, message: '当前会话没有这个工具' })
        const result = await host.executeTool(name, body.args ?? {}, { agent: { session: { id: sessionId } } })
        sendJson(res, 200, { ok: true, result })
      } catch (error) {
        sendJson(res, 400, { ok: false, message: String(error?.message ?? error) })
      }
    },
  }), 'agenticui: card query')

  // 静态壳和组件包与 DSH 共用登录栅栏。
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: '/examples',
        handler: (req, res) => {
          if (rejectUntrusted(ctx, req, res)) return
          return serveExamples(req, res)
        },
      }),
    'agenticui: examples',
  )

  // 独立壳入口：页面与会话同源，跳过去之后相对 import 继续落在 /examples 下
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: '/hello-ui',
        handler: (req, res) => {
          if (rejectUntrusted(ctx, req, res)) return
          res.writeHead(302, { location: '/examples/workspace/ui/live.html' + new URL(req.url, 'http://localhost').search, 'cache-control': 'no-store' })
          res.end()
        },
      }),
    'agenticui: shell',
  )

  // 工具只注册到主动接入的 agent 作用域，普通 agent 不安装任何限制或提示。
  ctx.on('agent/created', ({ agent }) => {
    const sessionId = agent?.session?.id
    if (!sessionId || !state.policies.has(sessionId) || !agent.ctx?.tools) return
    const allowed = state.allowed(sessionId)
    // 工作台会话不继承全局工具。DSH 的 restrict 仅过滤全局层。
    agent.ctx.effect(() => agent.ctx.tools.restrict({ allow: [] }), 'agenticui.restrict')
    for (const spec of state.tools) {
      if (!allowed.includes(spec.name)) continue
      agent.ctx.effect(() => agent.ctx.tools.register({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        output: { schema: RESULT_SCHEMA, render },
        execute: async (args, exec) => {
          const contextRef = isFormTool(spec.name) ? state.formContextBySession.get(sessionId) : undefined
          const runtimeExec = contextRef ? { ...exec, contextRef, messageId: contextRef } : exec
          return normalizeResult(await spec.execute(args, runtimeExec))
        },
      }), `agenticui.tool.${spec.name}`)
    }
    if (navigation && allowed.includes('ticket_open')) {
      agent.ctx.effect(() => agent.ctx.tools.register({
        name: 'open_pending_tasks',
        description: '当用户要求依次办理待办时，打开第一条待办并进入连续办理。每项业务提交均由人操作。',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: { schema: RESULT_SCHEMA, render },
        execute: async (_args, exec) => {
          if (port.session.currentOf(exec) !== sessionId) return { status: 'error', message: '会话不匹配' }
          try { return { status: 'ok', message: await navigation.start(sessionId) } }
          catch (error) { return { status: 'error', message: String(error.message) } }
        },
      }), 'agenticui.tool.open_pending_tasks')
    }
    if (!agent.ctx.systemPrompt) return
    for (const section of state.sections) {
      agent.ctx.effect(
        () =>
          agent.ctx.systemPrompt.section({
            name: section.name,
            order: section.order,
            interpolate: false,
            text: () => section.text({ sessionId: String(sessionId) }),
          }),
        `agenticui.prompt.${section.name}`,
      )
    }
  })

  // DSH 0.2.0-rc.2 的原生发送在入队时没有可挂载引用的钩子；消息到达 pre-step 时再消费
  // 工作区显式“引用当前表单”，并把它绑定到该消息 ID。普通消息不猜测最近一次读取。
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    const sessionId = agent?.session?.id
    if (!sessionId) return decision
    if (!state.policies.has(sessionId) || decision?.kind !== 'enter' || signal?.aborted) {
      state.formContextBySession.delete(sessionId)
      return decision
    }
    const direct = decision.messages.filter(isDirectUserMessage)
    if (!direct.length) {
      state.formContextBySession.delete(sessionId)
      return decision
    }
    const target = direct[direct.length - 1]
    const messageId = String(target.id)
    let formText = ''
    try {
      if (!host) return decision
      await host.consumeFormReference(sessionId, messageId)
      if (signal?.aborted) {
        state.formContextBySession.delete(sessionId)
        return decision
      }
      formText = host.formPromptFor(sessionId, { messageId })
    } catch (error) {
      logger?.warn?.(`agenticui: 表单上下文准备失败：${String(error?.message ?? error)}`)
    }
    if (!formText || signal?.aborted) {
      state.formContextBySession.delete(sessionId)
      return decision
    }
    state.formContextBySession.set(sessionId, messageId)
    const messages = []
    for (const message of decision.messages) {
      messages.push(message)
      if (message === target) messages.push(formContextMessage(formText))
    }
    return { ...decision, messages }
  })
}

function isFormTool(name) {
  return name === FORM_TOOLS.getValues || name === FORM_TOOLS.propose
}

function isDirectUserMessage(message) {
  return message?.role === 'user' && (message.source?.kind === 'user' || message.source?.kind === 'user-rpc')
}

function formContextMessage(text) {
  const source = {
    kind: 'agenticui-form',
    form: 'snapshot',
    sections: [{ name: 'agenticui-form', text }],
  }
  return freezeDeep({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source,
  })
}

function freezeDeep(value) {
  if (value === null || typeof value !== 'object') return value
  for (const item of Object.values(value)) freezeDeep(item)
  return Object.freeze(value)
}

async function createDemoSession(ctx, logger, state, mode, queries, title) {
  const controller = optionalService(ctx, 'sessionController')
  if (typeof controller?.create !== 'function') throw new Error('DSH 会话服务尚未就绪')
  // create 内可能同步触发 agent/created，必须预先登记由服务端分配的 ID。
  const sessionId = `session-${randomUUID()}`
  const tools = mode === 'visual' ? 'all' : queries
  state.policies.set(sessionId, { tools, interactiveAnswers: mode === 'visual' })
  try {
    const created = await controller.create({ sessionId, cwd: process.env.AGENTICUI_WORKSPACE ?? '/tmp/agenticui-workspace' })
    if (created?.sessionId !== sessionId) throw new Error('DSH 未确认指定会话')
  } catch (error) {
    state.policies.delete(sessionId)
    throw error
  }
  if (typeof controller.rename === 'function') {
    try {
      await controller.rename({ sessionId, title: title ?? (mode === 'visual' ? 'Agentic UI · 交互视图' : 'Agentic UI · 仅文字') })
    } catch (error) {
      logger?.warn?.(`agenticui: 会话 ${sessionId} 命名失败（不影响使用）：${String(error?.message ?? error)}`)
    }
  }
  return sessionId
}

/**
 * 框架的 UIHostPort 四端口 → DSH 服务。
 * @param {Record<string, any>} ctx
 * @param {Record<string, any>} state
 */
function createDshHostPort(ctx, state) {
  return {
    session: {
      policyFor: id => state.policies.get(id) ?? null,
      canAccess: (_req, id) => state.policies.has(id),
      /** 模型调工具时的当前会话：从 exec.agent 取，不从进程状态猜。 */
      currentOf(exec) {
        return exec?.agent?.session?.id ?? null
      },
    },

    tools: {
      register(spec) {
        state.tools.push(spec)
      },
      restrict(_names, forSession) {
        state.allowed = forSession
      },
    },

    prompt: {
      register(section) {
        state.sections.push(section)
      },
    },

    http: {
      route(prefix, handler) {
        state.routes.set(prefix, handler)
        return () => state.routes.delete(prefix)
      },
      fence(req, res) {
        return rejectUntrusted(ctx, req, res)
      },
    },
  }
}

/**
 * 用 composition 的 connection 栅栏拒掉不可信请求（Host/Origin + 浏览器会话认证）。
 * @returns {boolean} 已拒绝（调用方不要再写响应）
 */
function rejectUntrusted(ctx, req, res) {
  const connection = optionalService(ctx, 'connection')
  if (connection === undefined || typeof connection.requestRejection !== 'function') {
    sendJson(res, 503, { ok: false, code: 'no-fence', message: '没有 connection 服务：拒绝在无栅栏的组合里开放 /agentic' })
    return true
  }
  const rejection = connection.requestRejection(req)
  if (rejection === undefined) return false
  sendJson(res, typeof rejection === 'number' ? rejection : 403, {
    ok: false,
    code: 'untrusted-request',
    message: '请求没有通过 Host/Origin 或浏览器认证检查',
  })
  return true
}

/**
 * 取一个可能没有声明的服务：cordis 的 ctx 是代理，未 inject 的属性访问会抛错，`ctx.get` 缺席时返回 undefined。
 */
function optionalService(ctx, name) {
  return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name]
}

/** 框架返回 → DSH 的封闭 output.schema：data 不是对象就不带，其余键按类型留。 */
function normalizeResult(result) {
  const value = result !== null && typeof result === 'object' ? result : { status: 'error', message: String(result) }
  /** @type {Record<string, unknown>} */
  const out = { status: String(value.status ?? 'error') }
  if (value.data !== null && typeof value.data === 'object' && !Array.isArray(value.data)) out.data = value.data
  if (typeof value.message === 'string' && value.message !== '') out.message = value.message
  if (typeof value.code === 'string' && value.code !== '') out.code = value.code
  return out
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

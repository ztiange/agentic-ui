/**
 * workspace 的 DSH 宿主插件：把框架的 HostPort 五端口接到 DSH 上，让**真模型**在**真会话**里调 UI 工具。
 *
 * 与 `workspace/run.mjs` 的差别只有一处：那里是测试宿主，模型那一跳由 `/dev/tool` 按钮代替；
 * 这里宿主是 DSH，工具由模型自己决定调。框架与插件一字未改。
 *
 * 页面插件不进这个文件：面与 `resolveTarget` 在 `plugins/hello-world/`、`plugins/quotes/`，
 * 组合在 `workspace/compose.mjs`；这里只把组合交给框架，再托管一次静态资源。
 *
 * 三处形状差必须由本文件兜住：
 *
 * 1. 框架在 `mount()` 时**一次性**调 `tools.restrict` / `prompt.register`；DSH 的工具白名单与带会话的
 *    prompt 段只能在 agent 作用域里挂 —— 这里先记下，等 `agent/created` 再按会话挂。
 * 2. 框架工具的失败返回多一个 `code` 键，而 DSH 的 `output.schema` 是封闭对象 —— 声明里把它算进去。
 * 3. 框架的 `http.route` 要拿到原始 req/res（它自己读请求体、自己写 SSE 帧），DSH 的 prefix 路由正好给原始的。
 *
 * 绑定不落盘：示例用内存 KV，进程退出即丢；真实宿主把 `store.open` 换成 storage-domain。
 */
import { createAgenticHost } from '../../src/index.mjs'
import { createDemoDomain } from '../compose.mjs'
import { serveExamples } from '../static.mjs'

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
  /** 框架在 mount 时给的东西；DSH 要按 agent 作用域挂，先存着。 */
  const state = { allow: [], sections: [] }
  const domain = createDemoDomain()

  const host = createAgenticHost({
    // 组合根：宿主只声明用哪些插件，登记与适配器由组合器成对产生
    plugins: domain,
    host: createDshHostPort(ctx, logger, state),
    workspace: process.env.AGENTICUI_WORKSPACE ?? '/tmp/agenticui-workspace',
    logger,
    onEvent: (event) => {
      const { kind, at, ...rest } = event
      logger?.info?.(`[agentic] ${String(kind)} ${JSON.stringify(rest)}`)
    },
  })

  ctx.effect(() => {
    let disposed = false
    /** @type {null | (() => Promise<void>)} */
    let dispose = null
    host.ready.then(
      () => {
        if (!disposed) dispose = host.mount()
      },
      (error) => logger?.warn?.(`agenticui: 框架未就绪：${String(error?.message ?? error)}`),
    )
    return () => {
      disposed = true
      void dispose?.()
    }
  }, 'agenticui: agentic host')

  // 壳与 view 模块：与 /agentic 同源，浏览器已带 DSH 的登录 cookie，所以能过同一道栅栏。
  // 加一个页面插件不改这里：静态托管按 `static.mjs` 的一级目录白名单走，`plugins/` 整棵放行。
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
          res.writeHead(302, { location: '/examples/workspace/ui/live.html', 'cache-control': 'no-store' })
          res.end()
        },
      }),
    'agenticui: shell',
  )

  // 工具白名单与 prompt 段按会话挂：框架给的是全局的，DSH 的 agent 作用域才带会话身份。
  ctx.on('agent/created', ({ agent }) => {
    if (!agent?.ctx?.tools) return
    agent.ctx.effect(() => agent.ctx.tools.restrict({ allow: state.allow }), 'agenticui.restrict')

    const sessionId = agent.session?.id ?? agent.id
    if (agent.ctx.systemPrompt === undefined || sessionId === undefined) return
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
}

/**
 * 框架的 HostPort 五端口 → DSH 服务。
 * @param {Record<string, any>} ctx
 * @param {{ warn?: (message: string) => void, info?: (message: string) => void }} logger
 * @param {{ allow: string[], sections: { name: string, order: number, text: (context: { sessionId: string | null }) => string }[] }} state
 */
function createDshHostPort(ctx, logger, state) {
  return {
    session: {
      /** 只有壳调 `/select` / `/bind` 时才会走到：真会话由人在 DSH 里开，框架不替人开。 */
      async create({ title, workspace }) {
        const controller = optionalService(ctx, 'sessionController')
        if (controller === undefined || typeof controller.create !== 'function') {
          throw new Error('没有 sessionController 服务：这个组合里框架不能自己建会话')
        }
        const created = await controller.create({ cwd: workspace })
        const sessionId = created?.sessionId
        if (typeof sessionId !== 'string' || sessionId === '') throw new Error('创建会话没有返回 sessionId')
        if (typeof controller.rename === 'function') {
          try {
            await controller.rename({ sessionId, title })
          } catch (error) {
            logger?.warn?.(`agenticui: 会话 ${sessionId} 命名失败（不影响绑定）：${String(error?.message ?? error)}`)
          }
        }
        return sessionId
      },
      /** 模型调工具时的当前会话：从 exec.agent 取，不从进程状态猜。 */
      currentOf(exec) {
        return exec?.agent?.session?.id ?? exec?.agent?.id ?? null
      },
    },

    tools: {
      register(spec) {
        return ctx.effect(
          () =>
            ctx.tools.register({
              name: spec.name,
              description: spec.description,
              parameters: spec.parameters,
              output: { schema: RESULT_SCHEMA, render },
              execute: async (args, exec) => normalizeResult(await spec.execute(args, exec)),
            }),
          `agenticui.tool.${spec.name}`,
        )
      },
      restrict(names) {
        state.allow = [...names]
      },
    },

    prompt: {
      register(section) {
        state.sections.push(section)
      },
    },

    http: {
      route(prefix, handler) {
        return ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: prefix, handler }), `agenticui: route ${prefix}`)
      },
      fence(req, res) {
        return rejectUntrusted(ctx, req, res)
      },
    },

    store: {
      async open({ name }) {
        logger?.info?.(`agenticui: 绑定用内存 KV（${name}），进程退出即丢`)
        return memoryKv()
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

/** 内存 KV：框架要的只有 get / put / entries / size / close。 */
function memoryKv() {
  const map = new Map()
  return {
    get: (key) => map.get(key),
    put: async (key, value) => {
      map.set(key, value)
    },
    entries: () => [...map.entries()],
    get size() {
      return map.size
    },
    close: async () => {
      map.clear()
    },
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

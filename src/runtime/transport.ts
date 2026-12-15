/** HTTP 与 SSE 适配器。调用与宿主相同的会话端口，不解释表单或业务状态。 */
import type { WorkspacePort } from '../runtime.ts'
import type { UIHostPort, SessionRef } from '../ports.ts'
import type { Fields, Surface } from '../application.ts'
import { publicSurfaceOf } from './catalog.ts'
import {
  AgenticError, CODES, FORM_EDITING_CAPABILITY, PROTOCOL_VERSION, routesOf,
} from '../protocol.ts'
import { methodNotAllowed, readJsonBody, requireText, sendError, sendJson } from '../http.ts'

const PROTOCOL_HEADER = 'x-agentic-protocol'

export function createTransport(options: {
  host: UIHostPort
  namespace: string
  workspace: string
  prefix: string
  now(): number
  identityOf(): Promise<{ accountId: string, displayName?: string }>
  surfaceCount(): number
  visibleSurfaces(id: string): Surface[]
  workspaceFor(ref: SessionRef, req: unknown): WorkspacePort
  ackNavigation(body: Fields): Fields
  selectionOf(id: string): unknown
  onEvent?: (event: Fields) => void
  forms?: () => ((operation: string, body: Fields, req: any) => Promise<unknown>) | undefined
  formDisconnected?: (sessionId: string, connectionId: string) => void
}) {
  const { prefix, host, namespace, workspace, now, identityOf, visibleSurfaces, workspaceFor,
    ackNavigation, selectionOf } = options
  const routes = routesOf(prefix)
  type Subscriber = { send: (line: string) => void, close: () => void, connectionId?: string }
  const subscribers = new Map<string, Set<Subscriber>>()
  function publish(event: Record<string, unknown> & { sessionId: string }) {
    const payload = { ...event, at: new Date(now()).toISOString() }
    const line = `data: ${JSON.stringify(payload)}\n\n`
    for (const subscriber of subscribers.get(event.sessionId) ?? []) subscriber.send(line)
    // 观测回调不参与业务事务，失败不能把已提交的写入报告成失败。
    try { options.onEvent?.(structuredClone(payload)) } catch { /* 隔离宿主日志 */ }
    return payload
  }
  function publishTo(sessionId: string, connectionId: string, event: Record<string, unknown>) {
    const payload = { ...event, sessionId, at: new Date(now()).toISOString() }
    const line = `data: ${JSON.stringify(payload)}\n\n`
    let delivered = 0
    for (const subscriber of subscribers.get(sessionId) ?? []) {
      if (subscriber.connectionId !== connectionId) continue
      subscriber.send(line)
      delivered += 1
    }
    return delivered
  }
  function hasConnection(sessionId: string, connectionId: string): boolean {
    for (const subscriber of subscribers.get(sessionId) ?? []) {
      if (subscriber.connectionId === connectionId) return true
    }
    return false
  }
  function forbidden(): never {
    throw new AgenticError(403, CODES.sessionForbidden, '未授权访问该会话或使用该能力')
  }
  function canAccess(req: any, id: string, accountId: string) {
    return host.session.policyFor(id) != null && host.session.canAccess(req, id, accountId) === true
  }

  function authorizedSession(req: any, raw: unknown, accountId: string) {
    const id = requireText(raw, 'sessionId')
    if (!canAccess(req, id, accountId)) forbidden()
    return id
  }
  async function handler(req: any, res: any) {
    try {
      await dispatch(req, res)
    } catch (error) {
      sendError(res, error)
    }
  }

  async function dispatch(req: any, res: any) {
    const url = new URL(String(req.url ?? '/'), 'http://localhost')
    const stated = [req.headers?.[PROTOCOL_HEADER], ...url.searchParams.getAll('protocol')]
      .find((value) => value !== undefined && String(value) !== String(PROTOCOL_VERSION))
    if (stated !== undefined) {
      sendJson(res, 409, {
        ok: false,
        code: CODES.protocolMismatch,
        message: `协议版本不匹配：对方报 ${String(stated)}，本 host 是 ${PROTOCOL_VERSION}`,
        data: { protocolVersion: PROTOCOL_VERSION },
      })
      return
    }
    const pathname = url.pathname
    const under = pathname === prefix || pathname.startsWith(`${prefix}/`)
    const rest = under ? pathname.slice(prefix.length).replace(/^\/+|\/+$/g, '') : ''
    const segments = rest === '' ? [] : rest.split('/')
    const head = segments[0] ?? ''
    const tail = segments[1]
    const method = String(req.method ?? 'GET').toUpperCase()
    const leaf = segments.length <= 1
    // 协议最多两层路径，未知子路径一律拒绝。
    if (!under || segments.length > 2) return unknownRoute(res, pathname)

    if (head === 'status' && leaf) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET')
      return statusRoute(req, res)
    }
    if (head === 'surfaces' && leaf) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET')
      return guarded(req, res, async ({ identity }) => {
        const id = authorizedSession(req, url.searchParams.get('sessionId'), identity.accountId)
        return { body: { ok: true, surfaces: visibleSurfaces(id).map(publicSurfaceOf) } }
      })
    }
    if (head === 'events' && leaf) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET')
      return eventsRoute(req, res, url)
    }
    if (head === 'navigate' && tail === 'ack') {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      return guarded(req, res, async ({ identity }) => {
        const body = await readJsonBody(req)
        authorizedSession(req, body.sessionId, identity.accountId)
        return { body: { ok: true, ...ackNavigation(body) } }
      })
    }
    if (head === 'workspace' && leaf) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET')
      return guarded(req, res, async ({identity}) => {
        const sessionId = authorizedSession(req, url.searchParams.get('sessionId'), identity.accountId)
        const current = await workspaceFor({sessionId}, req).current()
        return { body: { ok: true, sessionId, current, selection: selectionOf(sessionId) } }
      })
    }
    if (head === 'openui' && ['open','query','row'].includes(tail ?? '')) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      return guarded(req, res, async ({ identity }) => {
        const body = await readJsonBody(req)
        const sessionId = authorizedSession(req, body.sessionId, identity.accountId)
        const port = workspaceFor({ sessionId }, req)
        const callId = requireText(body.callId, 'callId')
        if (tail === 'open') {
          const tool = requireText(body.tool, 'tool')
          return { body: { ok: true, ...await port.openUI(
            tool,
            body.args ?? {},
            callId,
            body.toolArgs ?? {},
          ) } }
        }
        if (tail === 'query') {
          return { body: { ok: true, ...await port.queryUI(callId, body.args ?? {}) } }
        }
        const link = requireText(body.link, 'link')
        const result = await port.openRow(callId, link, body.rowId)
        return {
          body: {
            ok: true,
            result: result.state === 'rejected'
              ? { status: 'error', code: result.code, message: result.reason, data: null }
              : { status: 'ok', state: result.state, data: result.data },
          },
        }
      })
    }
    if ((leaf && ['edit','submit','confirm','selection','back','discard'].includes(head)) ||
        (head === 'proposals' && tail === 'settle')) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      return guarded(req, res, async ({identity}) => {
        const body = await readJsonBody(req)
        const sessionId = authorizedSession(req, body.sessionId, identity.accountId)
        const port = workspaceFor({ sessionId }, req)
        const stamp = { generation: body.generation, draftVersion: body.draftVersion }
        switch (head) {
          case 'selection': return { body: { ok: true, ...await port.select(body.surface, body.items) } }
          case 'edit': return { body: { ok: true, ...await port.edit(stamp, body.fields) } }
          case 'proposals': await port.settle(body.proposalId, body.outcome); break
          case 'submit': return { body: { ok: true, result: await port.submit({
            ...stamp, submissionId: body.submissionId, actionId: body.actionId, fields: body.fields,
          }) } }
          case 'confirm': return { body: { ok: true, result: await port.confirm(body.confirmationId) } }
          case 'back': await port.back(); break
          case 'discard': await port.discard(stamp); break
        }
        return { body: { ok: true } }
      })
    }
    if (head === 'forms' && tail && ['bind','unbind','capture','reference','response','apply','dismiss'].includes(tail)) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST')
      const handler = options.forms?.()
      if (!handler) return unknownRoute(res, pathname)
      return guarded(req, res, async ({ identity }) => {
        const body = await readJsonBody(req)
        const sessionId = authorizedSession(req, body.sessionId, identity.accountId)
        const result = await handler(tail!, { ...body, sessionId }, req)
        return { body: { ok: true, ...(result && typeof result === 'object' ? result : {}) } }
      })
    }
    unknownRoute(res, pathname)
  }

  function unknownRoute(res: any, pathname: string) {
    sendJson(res, 404, {
      ok: false,
      code: CODES.unknownRoute,
      message: `未知路径：${pathname}`,
      data: { routes: Object.values(routes).filter((route) => typeof route === 'string') },
    })
  }

  /**
   * 一次请求的共同外壳：栅栏 → 身份 → 处理器 → JSON。
   */
  async function guarded(req: any, res: any, handle: (context: { identity: { accountId: string, displayName?: string } }) => Promise<{ status?: number, body: unknown }>) {
    if (host.http.fence(req, res)) return
    try {

      const identity = await identityOf()
      const result = await handle({ identity })
      sendJson(res, result.status ?? 200, result.body)
    } catch (error) {
      sendError(res, error)
    }
  }

  /**
   * 握手：协议版本、就绪状态与身份。后端不可达时也要能握手（身份如实为 null）。
   */
  async function statusRoute(req: any, res: any) {
    if (host.http.fence(req, res)) return

    let identity = null
    try {
      identity = await identityOf()
    } catch {
      identity = null
    }
    sendJson(res, 200, {
      ok: true,
      protocolVersion: PROTOCOL_VERSION,
      namespace,
      surfaceCount: options.surfaceCount(),
      ready: true,
      error: null,
      capabilities: { formEditing: FORM_EDITING_CAPABILITY },
      workspace: { configured: workspace !== '', path: workspace === '' ? null : workspace },
      identity,
    })
  }

  async function eventsRoute(req: any, res: any, url: URL) {
    if (host.http.fence(req, res)) return

    const { accountId } = await identityOf()
    const id = authorizedSession(req, url.searchParams.get('sessionId'), accountId)
    if (res.destroyed) return
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    })
    const members = subscribers.get(id) ?? new Set<Subscriber>()
    subscribers.set(id, members)
    const connectionId = typeof url.searchParams.get('connectionId') === 'string' && url.searchParams.get('connectionId')!.trim()
      ? url.searchParams.get('connectionId')!.trim() : undefined
    const heartbeat = setInterval(() => send(': ping\n\n'), 25000)
    heartbeat.unref()
    let disconnected = false
    const subscription: Subscriber = { send, close, connectionId }
    function close() {
      if (!members.delete(subscription)) return
      if (!members.size) subscribers.delete(id)
      clearInterval(heartbeat)
      if (!disconnected && connectionId) {
        disconnected = true
        options.formDisconnected?.(id, connectionId)
      }
      res.end()
    }
    function send(line: string) {
      try {
        if (!canAccess(req, id, accountId)) return close()
        res.write(line)
      } catch {
        close()
      }
    }
    members.add(subscription)
    res.once('close', close)
    send(': connected\n\n')
  }
  function close() {
    for (const group of subscribers.values()) {
      for (const subscriber of group) subscriber.close()
    }
  }
  return { handler, publish, publishTo, hasConnection, routes, close }
}

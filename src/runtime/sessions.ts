import { isDeepStrictEqual } from 'node:util'
import type { Tool } from '../application.ts'
import type { KV, ScopedSessionSpec, SessionProfile, SessionRef, UIHostPort } from '../ports.ts'
import type { SavedDraft, WorkspaceState } from './workspace.ts'
import { AgenticError, CODES } from '../protocol.ts'
import { requireText } from '../http.ts'
import { createKeyedQueue } from './serial.ts'
import { FORM_TOOLS } from '../form/types.ts'

export type Session = SessionRef & {
  actorId: string
  profile?: SessionProfile
  workspace: WorkspaceState
}

type Stored = { sessionId: string, draft?: SavedDraft }
export function createSessions(options: {
  host: UIHostPort
  namespace: string
  workspace: string
  identity: () => Promise<{ accountId: string }>
  makeWorkspace: (id: string, actor: string) => WorkspaceState
  lookup: (name: string) => Tool
  applicationSkills: () => ReadonlyMap<string, readonly string[]>
  collaborativeFormTools: () => ReadonlySet<string>
}) {
  const { host, namespace, workspace, identity, makeWorkspace, lookup } = options
  const sessions = new Map<string, Session>()
  const defaults = new Map<string, Stored>()
  const serial = createKeyedQueue()
  let store: KV | undefined
  function forbidden(): never { throw new AgenticError(403, CODES.sessionForbidden, '无权访问会话或工具') }
  function allowed(id: string, name: string) {
    const tools = host.session.policyFor(id)?.tools
    const profile = sessions.get(id)?.profile
    if (name === FORM_TOOLS.getValues || name === FORM_TOOLS.propose) {
      return [...options.collaborativeFormTools()].some(tool =>
        (tools === 'all' || !!tools?.includes(tool)) &&
        (!profile || profile.tools.includes(tool)))
    }
    return (tools === 'all' || !!tools?.includes(name)) && (!profile || profile.tools.includes(name))
  }
  function keyOf(actor: string, scope: ScopedSessionSpec['scope']) {
    return JSON.stringify([namespace, workspace, actor, scope.type, scope.id])
  }
  function attach(id: string, actorId: string): Session {
    if (!host.session.policyFor(id)) forbidden()
    const current = sessions.get(id)
    if (current) {
      if (current.actorId !== actorId) forbidden()
      return current
    }
    const session = { sessionId: id, actorId, workspace: makeWorkspace(id, actorId) }
    sessions.set(id, session)
    return session
  }
  async function create(title: string, profile: SessionProfile, actor: string) {
    if (!host.session.create) throw new AgenticError(503, CODES.notReady, '当前宿主无法创建会话')
    const id = requireText(await host.session.create({ title, workspace, profile: structuredClone(profile) }), 'sessionId')
    if (sessions.has(id)) forbidden()
    const session = attach(id, actor)
    session.profile = structuredClone(profile)
    return session
  }
  async function save(session: Session) {
    if (!session.scope) return
    const key = keyOf(session.actorId, session.scope)
    const next = { sessionId: session.sessionId, draft: session.workspace.save() }
    if (isDeepStrictEqual(defaults.get(key), next)) return
    if (store) await store.put(key, next)
    defaults.set(key, next)
  }

  function accessFor(session: Session, req?: unknown) {
    return async (tool: Tool) => {
      const { sessionId: id, actorId } = session
      if ((await identity()).accountId !== actorId || !allowed(id, tool.id) ||
          (req !== undefined && !host.session.canAccess(req, id, actorId))) forbidden()
      return host.session.policyFor(id) ?? forbidden()
    }
  }

  function withSession<T>(id: string, fn: (ws: WorkspaceState, access: ReturnType<typeof accessFor>) => Promise<T>, req?: unknown) {
    return serial('session:' + id, async () => {
      const actor = (await identity()).accountId
      if (req !== undefined && !host.session.canAccess(req, id, actor)) forbidden()
      const session = attach(id, actor)
      const result = await fn(session.workspace, accessFor(session, req))
      if ((await identity()).accountId !== actor || !host.session.policyFor(id) ||
          (req !== undefined && !host.session.canAccess(req, id, actor))) forbidden()
      await save(session)
      return result
    })
  }

  async function openFree(profile: SessionProfile): Promise<SessionRef> {
    const session = await create('自由会话', profile, (await identity()).accountId)
    return { sessionId: session.sessionId }
  }

  async function openScoped(spec: ScopedSessionSpec): Promise<SessionRef> {
    const actor = (await identity()).accountId
    const scope = { type: requireText(spec.scope.type, 'scope.type'), id: requireText(spec.scope.id, 'scope.id') }
    const key = keyOf(actor, scope)
    const entry = spec.entry
    const tool = entry && lookup(entry.toolId)
    if (entry?.entryRef && tool?.surface?.kind !== 'form') {
      throw new AgenticError(400, CODES.badPlugin, '办理入口必须指向 Form')
    }
    return serial('scope:' + key, async () => {
      if (host.store && !store) {
        await serial('storage', async () => {
          try { store ??= await host.store!.open({ name: 'agentic-sessions', version: 1 }) }
          catch { throw new AgenticError(503, CODES.storageUnavailable, '无法读取主题会话') }
        })
      }
      const prior = defaults.get(key) ?? store?.get(key) as Stored | undefined
      if (!prior && tool && !spec.profile.tools.includes(tool.id)) forbidden()
      const session = prior ? attach(prior.sessionId, actor) : await create(spec.title, spec.profile, actor)
      const id = session.sessionId
      return serial('session:' + id, async () => {
        if (session.scope && keyOf(actor, session.scope) !== key) forbidden()
        session.scope = scope
        session.profile = structuredClone(spec.profile)
        if (tool && !allowed(id, tool.id)) {
          session.workspace.reset()
          if (entry?.entryRef) session.workspace.restrictEntry()
          forbidden()
        }
        const draft = session.workspace.save() ?? prior?.draft
        if (draft?.entryRef && !entry?.entryRef) {
          session.workspace.reset()
          session.workspace.restrictEntry()
          forbidden()
        }
        if (tool && entry) {
          try {
            await session.workspace.invoke(tool, entry.args, accessFor(session),
              { entryRef: entry.entryRef, prior: draft })
          } catch (error) {
            session.workspace.reset()
            if (entry.entryRef) session.workspace.restrictEntry()
            throw error
          }
        } else if (draft && allowed(id, draft.toolId)) {
          await session.workspace.invoke(lookup(draft.toolId), draft.args, accessFor(session), { prior: draft })
        } else if (session.workspace.toolId && !allowed(id, session.workspace.toolId)) {
          session.workspace.reset()
        }
        if ((await identity()).accountId !== actor) forbidden()
        await save(session)
        return { sessionId: id, scope: { ...scope } }
      })
    })
  }
  function prompt(id: string) {
    const profile = sessions.get(id)?.profile
    if (!host.session.policyFor(id)) return ''
    const skills = new Set<string>()
    for (const [tool, names] of options.applicationSkills()) {
      if (!allowed(id, tool)) continue
      for (const name of names) skills.add(name)
    }
    for (const name of profile?.skills ?? []) skills.add(name)
    return [profile ? '会话上下文 ' + JSON.stringify(profile.context) : '',
      skills.size ? '会话技能 ' + [...skills].join('、') : ''].filter(Boolean).join('\n')
  }
  return { openFree, openScoped, withSession, allowed, prompt,
    get: (id: string) => sessions.get(id),
    async close() {
      sessions.clear()
      defaults.clear()
      await store?.close()
    },
  }
}

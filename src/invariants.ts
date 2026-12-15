/** 供接入方在独立测试会话验证 Tool 和工作区边界。检查不会提交业务动作。 */
import { isDeepStrictEqual } from 'node:util'
import type { Runtime, ToolCall, SessionRef } from './runtime.ts'
import type { Fields } from './application.ts'

export type InvariantFixture = {
  session: SessionRef
  call: ToolCall
  surface: string
  expected: Fields
  suggestion?: Fields
  readRevision?: () => Promise<string>
}

type Check = {
  id: string
  title: string
  verify(runtime: Runtime, fixture: InvariantFixture): Promise<boolean>
}

export const INVARIANTS: readonly Check[] = [
  {
    id: 'tool-surface', title: '会话有权使用该工具，且工具指向预期界面',
    async verify(runtime, { session, call, surface }) {
      return runtime.toolSpecs(session.sessionId).some(t => t.name === call.toolId && t.surfaceId === surface)
    },
  },
  {
    id: 'no-write-port', title: 'Agent 没有提交与确认方法',
    async verify(runtime, { session }) {
      const agent = runtime.agentFor(session)
      return !('submit' in agent || 'confirm' in agent)
    },
  },
  {
    id: 'open', title: '只派发界面，业务版本保持不变',
    async verify(runtime, { session, call, surface, readRevision }) {
      const before = await readRevision?.()
      const result = await runtime.agentFor(session).invoke(call)
      return result.state === 'dispatched' && result.surface === surface && !!result.commandId &&
        before === await readRevision?.()
    },
  },
  {
    id: 'target', title: '当前界面与预期业务对象一致',
    async verify(runtime, { session, surface, expected }) {
      const current = await runtime.workspaceFor(session).current()
      return !!current && current.surface === surface && Object.entries(expected).every(([key, value]) =>
        isDeepStrictEqual(current.target.params[key], value))
    },
  },
  {
    id: 'proposal', title: '建议不能修改草稿或业务状态，忽略后不能再次采用',
    async verify(runtime, { session, suggestion, readRevision }) {
      if (!suggestion) return true
      const workspace = runtime.workspaceFor(session)
      const agent = runtime.agentFor(session)
      const before = (await workspace.current())?.form
      if (!before) return false
      const revision = await readRevision?.()
      if (before.editing?.supported) {
        let blocked = false
        try { await agent.propose(before.generation, before.draftVersion, suggestion) }
        catch (error) { blocked = (error as { code?: string }).code === 'stale-workspace' }
        const after = (await workspace.current())?.form
        if (!blocked || !isDeepStrictEqual(after?.draft, before.draft) ||
            !isDeepStrictEqual(after?.proposal, before.proposal) ||
            await readRevision?.() !== revision) return false
        try { await agent.getValues(); return false }
        catch (error) {
          const code = (error as { code?: string }).code
          return code === 'form-unavailable' || code === 'stale-workspace'
        }
      }
      const id = await agent.propose(before.generation, before.draftVersion, suggestion)
      const current = (await workspace.current())?.form
      await workspace.settle(id, 'dismissed')
      if (current?.proposal?.proposalId !== id || !isDeepStrictEqual(current.draft, before.draft) ||
          await readRevision?.() !== revision) return false
      try { await workspace.settle(id, 'accepted'); return false }
      catch (err) { return (err as { code?: string }).code === 'stale-workspace' }
    },
  },
  {
    id: 'form-collab', title: '迁移表单不暴露旧草稿，未绑定时读取明确失败',
    async verify(runtime, { session, call }) {
      const current = await runtime.workspaceFor(session).current()
      if (!current?.form?.editing?.supported) return true
      const specs = runtime.toolSpecs(session.sessionId)
      const tool = specs.find(spec => spec.name === call.toolId)
      if (!tool || Object.hasOwn(tool.parameters.properties, 'draft')) return false
      if (!specs.some(spec => spec.name === 'form_get_values') ||
          !specs.some(spec => spec.name === 'form_propose')) return false
      if (runtime.formPromptFor(session.sessionId) !== '') return false
      try { await runtime.agentFor(session).getValues(); return false }
      catch (error) {
        const code = (error as { code?: string }).code
        return code === 'form-unavailable' || code === 'stale-workspace'
      }
    },
  },
  {
    id: 'unknown-tool', title: '拒绝未登记工具并保留工作区',
    async verify(runtime, { session }) {
      const workspace = runtime.workspaceFor(session)
      const before = await workspace.current()
      const result = await runtime.agentFor(session).invoke({ toolId: '?unknown', args: {} })
      return result.state === 'rejected' && isDeepStrictEqual(before, await workspace.current())
    },
  },
]

export async function verifyInvariants(runtime: Runtime, fixture: InvariantFixture) {
  const results = []
  for (const { id, title, verify } of INVARIANTS) {
    if (id === 'proposal' && !fixture.suggestion) continue
    try { results.push({ id, title, ok: await verify(runtime, fixture) }) }
    catch (error) { results.push({ id, title, ok: false, detail: String(error) }) }
  }
  return { ok: results.every(result => result.ok), results }
}

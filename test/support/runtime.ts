import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  createRuntime, type Application, type Fields, type SessionRef, type WorkspacePort,
} from '../../src/index.ts'
import { createTestHostPort, type TestHostPortOptions } from '../../src/testing/host.ts'
import { createDemoDomain } from '../../workspace/compose.ts'
import { mountTasks } from '../../workspace/tasks.ts'
import { callJson } from './hello.ts'

export const open = { toolId: 'ticket_open', args: { ticketId: 'T-1001' } }
export const first = 'triage-T-1001'
export const second = 'triage-T-1002'
export const triage = { actionId: 'triage', fields: { decision: 'accepted', note: '已核实' }, submissionId: 'triage-1' }
export const note = { actionId: 'addNote', fields: { note: '补充资料' }, submissionId: 'note-1' }
export async function form(ws: WorkspacePort) {
  const page = await ws.current()
  assert.ok(page?.form)
  return page.form
}
export async function stamp(ws: WorkspacePort) {
  const { generation, draftVersion } = await form(ws)
  return { generation, draftVersion }
}
export async function confirmable(ws: WorkspacePort) {
  const result = await ws.submit({ ...await stamp(ws), ...triage })
  assert.equal(result.state, 'pending')
  assert.ok(result.summary)
  assert.equal('credential' in result, false)
  return result.confirmationId
}
export function legacyApplications(applications: readonly Application[]): Application[] {
  return applications.map(application => ({
    ...application,
    capabilities: application.capabilities.map(capability => ({
      ...capability,
      tools: capability.tools.map(tool => {
        const surface = tool.surface
        if (surface?.kind !== 'form' || surface.readable === undefined) return tool
        const { readable: _readable, suggestible: _suggestible, dependencies: _dependencies, ...legacy } = surface
        return { ...tool, surface: legacy }
      }),
    })),
  }))
}

function createApp(t: TestContext, options: TestHostPortOptions, tasks: boolean, legacy: boolean) {
  let time = Date.now()
  const baseDomain = createDemoDomain({ now: () => time })
  const domain = legacy ? { ...baseDomain, applications: legacyApplications(baseDomain.applications) } : baseDomain
  const host = createTestHostPort(options)
  const events: Fields[] = []
  const runtime = createRuntime({ ...domain, host, onEvent: event => events.push(event) })
  const dispose = runtime.mount()
  const navigation = tasks ? mountTasks(host, runtime, domain) : undefined
  t.after(async () => { navigation?.dispose(); await dispose() })
  function ports(ref: SessionRef) {
    return { ref, ws: runtime.workspaceFor(ref), agent: runtime.agentFor(ref) }
  }
  const profile = { tools: runtime.toolSpecs().map(item => item.name), skills: [], context: {} }
  async function free() { return ports(await runtime.openFree(profile)) }
  async function direct() {
    const result = await free()
    assert.equal((await result.agent.invoke(open)).state, 'dispatched')
    return result
  }
  async function task(id = first) { return ports(await navigation!.driver.openTask(id)) }
  async function http() {
    const { url, close } = await host.listen()
    t.after(close)
    return {
      url,
      get: (path: string, id: string) => callJson(url, path + '?sessionId=' + id),
      post: (path: string, id: string, body: Fields = {}) => callJson(url, path,
        { method: 'POST', body: { ...body, sessionId: id } }),
    }
  }
  return { host, runtime, events, domain, navigation, profile, free, direct, task, http,
    advance: (ms: number) => { time += ms } }
}

export function app(t: TestContext, options: TestHostPortOptions = {}, tasks = true) {
  return createApp(t, options, tasks, false)
}

export function legacyApp(t: TestContext, options: TestHostPortOptions = {}, tasks = true) {
  return createApp(t, options, tasks, true)
}

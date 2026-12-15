import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { createRuntime, type Runtime } from '../../src/index.ts'
import { defineTool } from '../../src/application.ts'
import { createTestHostPort, type TestHostPortOptions } from '../../src/testing/host.ts'
import { createFormSessionClient, type FormSessionClient } from '../../src/form/browser.ts'
import {
  applyPatch, assertChangesAllowed, assertSchemaAllowed, cloneJson, descriptorFor, diffPaths,
  FormChangeError, normalizeFormChanges, validateExpected, watchedPaths,
} from '../../src/form/core.ts'
import type { FormMountContext } from '../../src/form/types.ts'
import type {
  AgenticFormAdapter, ApplyRequest, ApplyResult, FormChanges, FormDescriptor,
  FormEvent, JSONObject, PatchOp, ValidationResult,
} from '../../src/form/types.ts'
import { validateFieldList, type FieldSpec } from '../../src/registry.ts'
import { integer, nullable, object, oneOf, string, strings, type Schema } from '../../src/schema.ts'
import { PROTOCOL_VERSION } from '../../src/protocol.ts'
import { readSseEvent } from './hello.ts'
import { createDemoDomain } from '../../workspace/compose.ts'
import { mountTasks } from '../../workspace/tasks.ts'
import {
  createTicketEditorStore, createTicketFormAdapter, TICKET_DESCRIPTOR,
  type TicketEditorStore,
} from '../../capabilities/tickets/form.client.ts'

const profileFields = object({
  name: string().describe('姓名'),
  email: string().describe('邮箱'),
  secret: string().describe('隐藏资料'),
}).fields
const itemFields = object({
  id: string().required().describe('成员编号'),
  label: string().describe('成员标签'),
  internal: string().describe('内部备注'),
}).fields

export const generalFormFields: Schema = {
  fields: validateFieldList([
    ...object({
      title: string().describe('标题'),
      note: string().describe('办理备注'),
      optionalText: nullable(string().describe('可选说明')),
      secret: string().describe('隐藏内容'),
      readOnly: string().describe('只读状态'),
      budget: integer().min(0).max(100000).describe('预算'),
      startDate: string().describe('开始日期'),
      endDate: string().describe('结束日期'),
      status: oneOf('draft', 'submitted').describe('状态'),
    }).fields,
    { name: 'profile', type: 'object', description: '个人资料', fields: profileFields },
    {
      name: 'items', type: 'array', description: '成员列表', required: true, minItems: 0, maxItems: 20,
      items: { name: 'item', type: 'object', description: '条目', fields: itemFields },
    },
    {
      name: 'tags', type: 'array', description: '标签列表',
      items: { ...strings().spec.items!, name: 'item' },
    },
  ], '通用表单'),
  parse(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('需要对象')
    return raw as Record<string, unknown>
  },
}

export const generalReadable = [
  '/title', '/note', '/optionalText', '/readOnly', '/budget', '/startDate', '/endDate', '/status',
  '/profile/name', '/profile/email', '/items/*/id', '/items/*/label', '/items/*/internal', '/tags/*',
]
export const generalSuggestible = [
  '/title', '/note', '/optionalText', '/budget', '/startDate', '/endDate',
  '/profile/name', '/profile/email', '/items/*/id', '/items/*/label', '/items/*/internal', '/tags/*',
]
export const generalDependencies = { '/budget': ['/startDate', '/endDate'] }

export const generalInitialValues: JSONObject = {
  title: '原始标题',
  note: '原始备注',
  secret: 'TOP-SECRET',
  readOnly: 'locked',
  budget: 100,
  startDate: '2026-12-14',
  endDate: '2026-12-18',
  status: 'draft',
  profile: { name: '张三', email: 'zhang@example.com', secret: 'PROFILE-SECRET' },
  items: [
    { id: 'a', label: '成员甲', internal: '内部甲' },
    { id: 'b', label: '成员乙', internal: '内部乙' },
  ],
  tags: ['red', 'green'],
}

export function generalDescriptor(input: {
  readable?: readonly string[]
  suggestible?: readonly string[]
  dependencies?: Readonly<Record<string, readonly string[]>>
} = {}): FormDescriptor {
  return descriptorFor({
    id: 'general.form',
    title: '通用表单',
    fields: generalFormFields.fields,
    readable: input.readable ?? generalReadable,
    suggestible: input.suggestible ?? generalSuggestible,
    dependencies: input.dependencies ?? generalDependencies,
  })
}

export function waitFor<T>(
  probe: () => T | Promise<T>, label = '条件', timeoutMs = 3000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  return (async () => {
    while (Date.now() < deadline) {
      try {
        const value = await probe()
        if (value) return value
      } catch (error) {
        lastError = error
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw lastError instanceof Error ? lastError : new Error('等待超时：' + label)
  })()
}

export type MemoryFormAdapterOptions = {
  descriptor: FormDescriptor
  fields: readonly FieldSpec[]
  initialValues: JSONObject
  bindingId: () => string | undefined
  beforeRead?: () => void | Promise<void>
  beforeValidate?: (changes: PatchOp[]) => void | Promise<void>
  validate?: (input: {
    changes: PatchOp[], current: JSONObject, candidate: JSONObject,
  }) => ValidationResult | Promise<ValidationResult>
  beforeApply?: (request: ApplyRequest) => void | Promise<void>
  afterWrite?: (input: { request: ApplyRequest, candidate: JSONObject }) => void | Promise<void>
}

export type MemoryFormAdapter = AgenticFormAdapter & {
  readonly store: { values: JSONObject }
  readonly stats: {
    reads: number
    validations: number
    applies: number
    writes: number
    conflicts: number
    rejections: number
  }
  setValues(next: JSONObject): void
  patchValues(changes: FormChanges): JSONObject
}

export function createMemoryFormAdapter(options: MemoryFormAdapterOptions): MemoryFormAdapter {
  const store = { values: cloneJson(options.initialValues) }
  const stats = { reads: 0, validations: 0, applies: 0, writes: 0, conflicts: 0, rejections: 0 }
  const applied = new Map<string, { fingerprint: string, result: ApplyResult }>()
  const readableDescriptor: FormDescriptor = { ...options.descriptor, suggestible: options.descriptor.readable.slice() }

  function remember(key: string, fingerprint: string, result: ApplyResult) {
    applied.set(key, { fingerprint, result: structuredClone(result) })
    while (applied.size > 128) applied.delete(applied.keys().next().value!)
  }

  function issue(error: unknown): ValidationResult {
    if (error instanceof FormChangeError) {
      return { valid: false, issues: [{ ...(error.path ? { path: error.path } : {}), message: error.message }] }
    }
    return { valid: false, issues: [{ message: error instanceof Error ? error.message : '字段不合法' }] }
  }

  const adapter: MemoryFormAdapter = {
    store,
    stats,
    setValues(next) { store.values = cloneJson(next) },
    patchValues(changes) {
      store.values = applyPatch(store.values, changes)
      return cloneJson(store.values)
    },
    describe: () => structuredClone(options.descriptor),
    async getValues() {
      stats.reads += 1
      await options.beforeRead?.()
      return cloneJson(store.values)
    },
    async validate(rawChanges) {
      stats.validations += 1
      try {
        const changes = normalizeFormChanges(rawChanges)
        await options.beforeValidate?.(changes)
        const current = cloneJson(store.values)
        const candidate = applyPatch(current, changes)
        assertChangesAllowed(changes, options.descriptor, options.fields, current, candidate)
        assertSchemaAllowed(changes, options.fields, current, candidate, options.descriptor.readable)
        return options.validate ? await options.validate({ changes, current, candidate }) : { valid: true }
      } catch (error) {
        return issue(error)
      }
    },
    async applyChanges(request) {
      stats.applies += 1
      if (options.bindingId() && request.bindingId !== options.bindingId()) return { state: 'stale' }
      const key = request.bindingId + '\u0000' + request.requestId
      const fingerprint = JSON.stringify([request.changes, request.expected])
      const prior = applied.get(key)
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          stats.rejections += 1
          return { state: 'rejected', issues: [{ message: '同一请求编号不能用于不同内容' }] }
        }
        return structuredClone(prior.result)
      }
      await options.beforeApply?.(request)
      let current: JSONObject
      let candidate: JSONObject
      let changes: PatchOp[]
      try {
        changes = normalizeFormChanges(request.changes)
        current = cloneJson(store.values)
        candidate = applyPatch(current, changes)
        assertChangesAllowed(changes, readableDescriptor, options.fields, current, candidate)
        assertSchemaAllowed(changes, options.fields, current, candidate, options.descriptor.readable)
      } catch (error) {
        stats.rejections += 1
        const checked = issue(error)
        return { state: 'rejected', issues: checked.valid ? [] : checked.issues }
      }
      const expectedPaths = new Set(request.expected.map(item => item.path))
      const watched = watchedPaths(changes, current, candidate, options.descriptor)
      if (watched.some(path => !expectedPaths.has(path))) {
        stats.rejections += 1
        return { state: 'rejected', issues: [{ message: '缺少必要的预期值' }] }
      }
      const conflicts = validateExpected(current, request.expected)
      if (conflicts.length) {
        stats.conflicts += 1
        return { state: 'conflict', paths: conflicts }
      }
      const changed = diffPaths(current, candidate)
      if (!changed.length) {
        const result: ApplyResult = { state: 'unchanged' }
        remember(key, fingerprint, result)
        return structuredClone(result)
      }
      store.values = cloneJson(candidate)
      stats.writes += 1
      const result: ApplyResult = { state: 'applied', paths: changed }
      remember(key, fingerprint, result)
      await options.afterWrite?.({ request, candidate })
      return structuredClone(result)
    },
  }
  return adapter
}

export async function connectBrowserForm(input: {
  t: TestContext
  url: string
  sessionId: string
  initialEvent: any
  descriptor: FormDescriptor
  createAdapter: (mount: FormMountContext) => AgenticFormAdapter
  ready: () => boolean | Promise<boolean>
  subscribe?: (listener: (event: FormEvent) => void) => () => void
}): Promise<{
  client: FormSessionClient
  mount: FormMountContext
  adapter: AgenticFormAdapter
  close: () => Promise<void>
}> {
  const client = createFormSessionClient(input.sessionId, { prefix: input.url + '/agentic' })
  const controller = new AbortController()
  const response = await fetch(
    input.url + '/agentic/events?sessionId=' + encodeURIComponent(input.sessionId) +
    '&connectionId=' + encodeURIComponent(client.connectionId) +
    '&protocol=' + PROTOCOL_VERSION,
    { signal: controller.signal },
  )
  assert.equal(response.status, 200)
  const reader = response.body!.getReader()
  const buffer = { buffer: '' }
  let closed = false
  const pump = (async () => {
    try {
      for (;;) {
        const event = await readSseEvent(reader, buffer)
        if (client.receive(event)) continue
        client.observe(event)
      }
    } catch {
      // 连接关闭时 reader 会拒绝。
    }
  })()
  const close = async () => {
    if (closed) return
    closed = true
    client.dispose()
    controller.abort()
    await reader.cancel().catch(() => undefined)
    await pump.catch(() => undefined)
  }
  input.t.after(close)

  client.observe(input.initialEvent)
  const mount = client.formMountFor(input.initialEvent)
  assert.ok(mount, '表单应生成挂载上下文')
  const adapter = input.createAdapter(mount)
  mount.register({
    descriptor: structuredClone(input.descriptor), adapter,
    ...(input.subscribe ? { subscribe: input.subscribe } : {}),
  })
  await waitFor(input.ready, '表单绑定就绪')
  return { client, mount, adapter, close }
}

export async function createFormHarness(t: TestContext, input: {
  readable?: readonly string[]
  suggestible?: readonly string[]
  dependencies?: Readonly<Record<string, readonly string[]>>
  initialValues?: JSONObject
  formTimeoutMs?: number
  hostOptions?: TestHostPortOptions
  subscribe?: (listener: (event: FormEvent) => void) => () => void
  adapter?: Partial<Pick<MemoryFormAdapterOptions, 'beforeRead' | 'beforeValidate' | 'validate' | 'beforeApply' | 'afterWrite'>>
} = {}) {
  const descriptor = generalDescriptor({
    ...(input.readable ? { readable: input.readable } : {}),
    ...(input.suggestible ? { suggestible: input.suggestible } : {}),
    ...(input.dependencies ? { dependencies: input.dependencies } : {}),
  })
  const dataSchema = object({ id: string().required() })
  const tool = defineTool({
    id: 'general_open',
    description: '打开通用表单',
    resolver: { input: object({}), output: dataSchema, resolve: () => ({ data: { id: 'F-1' } }) },
    surface: {
      kind: 'form', id: descriptor.id, title: descriptor.title, rendererId: 'general',
      dataSchema, fields: generalFormFields, agentFields: ['title', 'note'],
      readable: descriptor.readable, suggestible: descriptor.suggestible,
      ...(descriptor.dependencies ? { dependencies: descriptor.dependencies } : {}),
      actions: [],
    },
    toAgent: ({ id }) => ({ id }),
  })
  const host = createTestHostPort(input.hostOptions)
  const runtime: Runtime = createRuntime({
    host,
    namespace: 'formtest',
    identity: async () => ({ accountId: 'alice' }),
    applications: [{ id: 'general', name: '通用', capabilities: [{ id: 'general.form', tools: [tool] }] }],
    ...(input.formTimeoutMs !== undefined ? { formTimeoutMs: input.formTimeoutMs } : {}),
  })
  const dispose = runtime.mount()
  const { url, close: closeServer } = await host.listen()
  let connecting: Awaited<ReturnType<typeof connectBrowserForm>> | undefined
  t.after(async () => {
    await connecting?.close()
    await closeServer()
    await dispose()
  })
  const ref = await runtime.openFree({ tools: [tool.id], skills: [], context: {} })
  const ws = runtime.workspaceFor(ref)
  const agent = runtime.agentFor(ref)
  const opened = await agent.invoke({ toolId: tool.id, args: {} })
  assert.equal(opened.state, 'dispatched')
  const page = await ws.current()
  assert.ok(page?.form, '表单应已打开')
  const initialEvent = { ...page, sessionId: ref.sessionId }
  const initialValues = input.initialValues ?? generalInitialValues
  let adapter!: MemoryFormAdapter
  connecting = await connectBrowserForm({
    t, url, sessionId: ref.sessionId, initialEvent, descriptor,
    ready: async () => (await ws.current())?.form?.editing?.ready === true,
    createAdapter: mount => {
      adapter = createMemoryFormAdapter({
        descriptor,
        fields: generalFormFields.fields,
        initialValues,
        bindingId: () => mount.bindingId,
        ...(input.adapter ?? {}),
      })
      return adapter
    },
    ...(input.subscribe ? { subscribe: input.subscribe } : {}),
  })
  const { client, mount } = connecting
  const toolCall = (name: string, args: Record<string, unknown> = {}, contextRef?: string) =>
    host.callTool(name, args, ref.sessionId, undefined, contextRef)
  const capture = async (messageId: string) => {
    const result = await client.capture(messageId)
    assert.ok(result, '应有可捕获的表单')
    return result
  }
  const request = (operation: 'capture' | 'reference' | 'apply' | 'dismiss', body: Record<string, unknown> = {}) =>
    mount.request!(operation, body)
  return {
    descriptor, tool, host, runtime, url, ref, sessionId: ref.sessionId, ws, agent,
    page, initialEvent, client, mount, adapter, toolCall, capture, request,
    disconnect: () => connecting?.close(),
    current: async () => (await ws.current())?.form,
  }
}

export async function createTicketFormHarness(t: TestContext, input: {
  open?: 'direct' | 'task'
  initial?: { note?: string, decision?: string }
  formTimeoutMs?: number
  hostOptions?: TestHostPortOptions
  subscribe?: (listener: (event: FormEvent) => void) => () => void
  onEvent?: (event: Record<string, any>) => void
  createStore?: () => TicketEditorStore
  adapter?: {
    notify?: (paths: string[], source: 'user' | 'proposal') => void
    setNote?: (value: string) => void
  }
} = {}) {
  const domain = createDemoDomain()
  const host = createTestHostPort(input.hostOptions)
  const runtime = createRuntime({
    ...domain,
    host,
    ...(input.onEvent ? { onEvent: input.onEvent } : {}),
    ...(input.formTimeoutMs !== undefined ? { formTimeoutMs: input.formTimeoutMs } : {}),
  })
  const dispose = runtime.mount()
  const navigation = input.open === 'task' ? mountTasks(host, runtime, domain) : undefined
  const { url, close: closeServer } = await host.listen()
  let connecting: Awaited<ReturnType<typeof connectBrowserForm>> | undefined
  t.after(async () => {
    await connecting?.close()
    navigation?.dispose()
    await closeServer()
    await dispose()
  })
  const ref = navigation
    ? await navigation.driver.openTask('triage-T-1001')
    : await runtime.openFree({ tools: ['ticket_open'], skills: [], context: {} })
  const ws = runtime.workspaceFor(ref)
  const agent = runtime.agentFor(ref)
  if (!navigation) {
    const opened = await agent.invoke({ toolId: 'ticket_open', args: { ticketId: 'T-1001' } })
    assert.equal(opened.state, 'dispatched')
  }
  const page = await ws.current()
  assert.ok(page?.form)
  const initialEvent = { ...page, sessionId: ref.sessionId }
  const store = input.createStore?.() ?? createTicketEditorStore(input.initial ?? {})
  connecting = await connectBrowserForm({
    t,
    url,
    sessionId: ref.sessionId,
    initialEvent,
    descriptor: TICKET_DESCRIPTOR,
    ready: async () => (await ws.current())?.form?.editing?.ready === true,
    createAdapter: mount => createTicketFormAdapter(store, {
      ...(input.adapter ?? {}),
      bindingId: () => mount.bindingId,
    }),
    ...(input.subscribe ? { subscribe: input.subscribe } : {}),
  })
  const { client, mount } = connecting
  const adapter = connecting.adapter as ReturnType<typeof createTicketFormAdapter>
  const toolCall = (name: string, args: Record<string, unknown> = {}, contextRef?: string) =>
    host.callTool(name, args, ref.sessionId, undefined, contextRef)
  const capture = async (messageId: string) => {
    const result = await client.capture(messageId)
    assert.ok(result, '应有可捕获的工单表单')
    return result
  }
  const request = (operation: 'capture' | 'reference' | 'apply' | 'dismiss', body: Record<string, unknown> = {}) =>
    mount.request!(operation, body)
  return {
    domain, host, runtime, url, ref, sessionId: ref.sessionId, ws, agent, navigation,
    page, initialEvent, client, mount, adapter, store, descriptor: TICKET_DESCRIPTOR,
    toolCall, capture, request,
    disconnect: () => connecting?.close(),
    current: async () => (await ws.current())?.form,
  }
}

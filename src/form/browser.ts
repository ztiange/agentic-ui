/** Browser-side form binding and cross-end request bridge. No React or Node-only imports. */
import { PROTOCOL_VERSION } from '../protocol.ts'
import { isJSONValue, isPlainObject } from './core.ts'
import type {
  ApplyRequest, FormDescriptor, FormMountContext, FormRegistration, FormState, JSONObject,
} from './types.ts'

export type FormRequestEvent = {
  kind: 'form-request'
  sessionId: string
  requestId: string
  bindingId: string
  operation: 'read' | 'validate' | 'apply'
  payload: Record<string, unknown>
}

export type FormBindingInfo = {
  bindingId: string
  connectionId: string
  surface: string
  instanceId: string
  descriptor: FormDescriptor
}

type MountRecord = {
  key: string
  surface: string
  instanceId: string
  bindingId: string
  connectionId: string
  registration?: FormRegistration
  unsubscribe?: () => void
  descriptor?: FormDescriptor
  bindingPromise?: Promise<FormBindingInfo>
  chain: Promise<void>
  disposed: boolean
  context: FormMountContext
}

export type FormCaptureResult = {
  snapshotId?: string
  bindingId: string
  instanceId: string
  armed?: boolean
}

export interface FormSessionClient {
  readonly sessionId: string
  readonly connectionId: string
  formMountFor(event: any): FormMountContext | undefined
  observe(event: any): void
  receive(event: any): boolean
  capture(contextRef?: string, mode?: 'send' | 'reference'): Promise<FormCaptureResult | null>
  reference(): Promise<FormCaptureResult | null>
  dispose(): void
}

export type FormRequestOptions = {
  prefix?: string
  fetchImpl?: typeof fetch
  createId?: (prefix: string) => string
}

export type ApplyRequestIds = {
  /** 同一确认请求重试时复用编号；内容或决定变化时使用新编号。 */
  forRequest(key: string): string
  /** 已收到确定回应后释放；网络结果未知时保留，供重试核实。 */
  complete(key: string): void
}

let fallbackCounter = 0

function newId(prefix: string, factory?: (prefix: string) => string): string {
  if (factory) return factory(prefix)
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return `${prefix}-${cryptoApi.randomUUID()}`
  fallbackCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${fallbackCounter}`
}

function baseOf(options: FormRequestOptions): string {
  return (options.prefix ?? '/agentic').replace(/\/+$/, '')
}

export async function formRequest(
  path: string,
  sessionId: string,
  body: Record<string, unknown> = {},
  options: FormRequestOptions = {},
): Promise<Record<string, any>> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持表单请求')
  const response = await fetchImpl(`${baseOf(options)}/${path.replace(/^\/+/, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agentic-protocol': String(PROTOCOL_VERSION) },
    body: JSON.stringify({ ...body, sessionId }),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.ok) {
    const error = new Error(data?.message || '表单请求失败') as Error & { status?: number, code?: string }
    error.status = response.status
    if (typeof data?.code === 'string') error.code = data.code
    throw error
  }
  return data
}

export function createApplyRequestIds(
  createId: (prefix: string) => string = prefix => newId(prefix),
): ApplyRequestIds {
  const pending = new Map<string, string>()
  return {
    forRequest(key) {
      const existing = pending.get(key)
      if (existing) return existing
      const id = createId('form-apply')
      pending.set(key, id)
      while (pending.size > 32) pending.delete(pending.keys().next().value!)
      return id
    },
    complete(key) {
      pending.delete(key)
    },
  }
}

export function createFormSessionClient(
  sessionId: string,
  options: FormRequestOptions = {},
): FormSessionClient {
  const connectionId = newId('form-conn', options.createId)
  const mounts = new Map<string, MountRecord>()
  const byBinding = new Map<string, MountRecord>()
  let activeKey: string | undefined
  let disposed = false

  function keyOf(surface: string, instanceId: string): string {
    return [sessionId, surface, instanceId].join('\u0000')
  }

  function enqueue<T>(mount: MountRecord, task: () => Promise<T>): Promise<T> {
    const run = mount.chain.then(task, task)
    mount.chain = run.then(() => undefined, () => undefined)
    return run
  }

  function unbind(mount: MountRecord): Promise<void> {
    if (mount.disposed) return Promise.resolve()
    mount.disposed = true
    mount.unsubscribe?.()
    mount.unsubscribe = undefined
    mounts.delete(mount.key)
    byBinding.delete(mount.bindingId)
    if (activeKey === mount.key) activeKey = undefined
    if (!mount.registration && !mount.bindingPromise) return Promise.resolve()
    return enqueue(mount, async () => {
      try {
        await formRequest('forms/unbind', sessionId, {
          bindingId: mount.bindingId,
          connectionId,
        }, options)
      } catch {
        // 页面卸载后的解绑是尽力而为；服务端仍会按绑定和实例复核。
      }
    })
  }

  function mountFor(surface: string, instanceId: string): MountRecord {
    const key = keyOf(surface, instanceId)
    const existing = mounts.get(key)
    if (existing && !existing.disposed) return existing
    const bindingId = newId('form-bind', options.createId)
    let mount!: MountRecord
    mount = {
      key,
      surface,
      instanceId,
      bindingId,
      connectionId,
      chain: Promise.resolve(),
      disposed: false,
      context: {
        instanceId,
        get bindingId() { return mount.bindingId },
        connectionId,
        request(operation, body = {}) {
          return formRequest(`forms/${operation}`, sessionId, {
            ...body, bindingId: mount.bindingId, connectionId,
          }, options)
        },
        register(registration) {
          if (mount.disposed) return () => {}
          mount.registration = registration
          mount.descriptor = registration.descriptor
          mount.unsubscribe?.()
          mount.unsubscribe = registration.subscribe?.(event => {
            if (mount.disposed || mount.registration !== registration) return
            if (!event || event.bindingId !== mount.bindingId) return
            if (event.type === 'dispose') void unbind(mount)
            if (event.type === 'reset') rebind(mount, registration)
          })
          bindRegistration(mount, registration)
          let released = false
          return () => {
            if (released) return
            released = true
            if (mount.registration !== registration) return
            mount.registration = undefined
            mount.bindingPromise = undefined
            mount.unsubscribe?.()
            mount.unsubscribe = undefined
            void enqueue(mount, async () => {
              if (mount.registration) return
              try {
                await formRequest('forms/unbind', sessionId, {
                  bindingId: mount.bindingId,
                  connectionId,
                }, options)
              } catch {
                // 清理失败不影响本地新表单。
              }
            })
          }
        },
      },
    }
    mounts.set(key, mount)
    byBinding.set(bindingId, mount)
    return mount
  }

  function bindRegistration(mount: MountRecord, registration: FormRegistration): Promise<FormBindingInfo> {
    const bindingId = mount.bindingId
    const bindingPromise = enqueue(mount, async () => {
      const result = await formRequest('forms/bind', sessionId, {
        bindingId,
        connectionId,
        surface: mount.surface,
        instanceId: mount.instanceId,
        descriptor: registration.descriptor,
      }, options)
      if (!mount.disposed && mount.registration === registration && mount.bindingId === bindingId) {
        mount.descriptor = result.descriptor ?? registration.descriptor
      }
      return {
        bindingId,
        connectionId,
        surface: mount.surface,
        instanceId: mount.instanceId,
        descriptor: mount.bindingId === bindingId
          ? mount.descriptor ?? registration.descriptor
          : registration.descriptor,
      }
    })
    if (mount.bindingId === bindingId) mount.bindingPromise = bindingPromise
    // 捕获绑定错误，真正需要它时再抛出，避免页面卸载后的异常。
    void bindingPromise.catch(() => undefined)
    return bindingPromise
  }

  function rebind(mount: MountRecord, registration: FormRegistration): void {
    const previousBindingId = mount.bindingId
    byBinding.delete(previousBindingId)
    mount.bindingId = newId('form-bind', options.createId)
    byBinding.set(mount.bindingId, mount)
    mount.registration = registration
    mount.descriptor = registration.descriptor
    bindRegistration(mount, registration)
  }

  function observe(event: any): void {
    if (disposed) return
    if (event === null || event === undefined) {
      for (const mount of [...mounts.values()]) void unbind(mount)
      return
    }
    if (event.sessionId !== sessionId) return
    const form = event.form as FormState | undefined
    if (event.kind === 'form-request') return
    if (form?.editing?.supported && form.instanceId) {
      const mount = mountFor(String(event.surface ?? ''), form.instanceId)
      activeKey = mount.key
      for (const other of [...mounts.values()]) {
        if (other.key !== mount.key) void unbind(other)
      }
      return
    }
    // 临时预览保留原绑定，回到同一实例时不用重新读取或重建。
    if (event.preview === true) return
    if (event.target?.kind === 'page') {
      for (const mount of [...mounts.values()]) void unbind(mount)
    }
  }

  function formMountFor(event: any): FormMountContext | undefined {
    if (disposed || !event || event.sessionId !== sessionId) return undefined
    const form = event.form as FormState | undefined
    if (!form?.editing?.supported || !form.instanceId) return undefined
    const mount = mountFor(String(event.surface ?? ''), form.instanceId)
    activeKey = mount.key
    return mount.context
  }

  async function respond(body: Record<string, unknown>): Promise<void> {
    try {
      await formRequest('forms/response', sessionId, body, options)
    } catch {
      // 回执失败由 Runtime 超时处理；浏览器不重放写入。
    }
  }

  async function processRequest(event: FormRequestEvent): Promise<void> {
    const mount = byBinding.get(event.bindingId)
    const registration = mount?.registration
    const base = {
      requestId: event.requestId,
      bindingId: event.bindingId,
      connectionId,
    }
    if (!mount || !registration || mount.disposed) {
      await respond({ ...base, ok: false, error: '表单页面尚未就绪或绑定已失效' })
      return
    }
    try {
      let result: unknown
      if (event.operation === 'read') {
        const values = await registration.adapter.getValues()
        if (!isPlainObject(values) || !isJSONValue(values)) throw new Error('表单读取结果不是合法 JSON 对象')
        result = values
      } else if (event.operation === 'validate') {
        result = await registration.adapter.validate(event.payload.changes as any)
      } else if (event.operation === 'apply') {
        result = await registration.adapter.applyChanges(event.payload as unknown as ApplyRequest)
      } else {
        throw new Error('未知的表单请求')
      }
      if (mount.disposed || mount.registration !== registration || mount.bindingId !== event.bindingId) {
        await respond({ ...base, ok: false, error: '表单绑定已失效' })
        return
      }
      await respond({ ...base, ok: true, result })
    } catch (error) {
      await respond({
        ...base, ok: false,
        error: error instanceof Error ? error.message : '表单处理失败',
      })
    }
  }

  function receive(event: any): boolean {
    if (!event || event.kind !== 'form-request' || event.sessionId !== sessionId) return false
    const mount = byBinding.get(String(event.bindingId ?? ''))
    // 其他窗口或旧绑定的定向请求不属于本页面：静默忽略，不能回执成「未就绪」。
    if (!mount) return true
    if (mount.connectionId !== connectionId) return true
    void processRequest(event as FormRequestEvent)
    return true
  }

  async function capture(contextRef?: string, mode: 'send' | 'reference' = 'send'): Promise<FormCaptureResult | null> {
    if (disposed || !activeKey) return null
    const mount = mounts.get(activeKey)
    if (!mount || mount.disposed) return null
    if (!mount.registration || !mount.bindingPromise) throw new Error('表单尚未就绪，无法完成读取')
    await mount.bindingPromise
    const result = mode === 'reference'
      ? await formRequest('forms/reference', sessionId, {
          bindingId: mount.bindingId, connectionId,
        }, options)
      : await formRequest('forms/capture', sessionId, {
          bindingId: mount.bindingId, connectionId,
          ...(contextRef ? { contextRef } : {}),
        }, options)
    return result as FormCaptureResult
  }

  return {
    sessionId,
    connectionId,
    formMountFor,
    observe,
    receive,
    capture,
    reference: () => capture(undefined, 'reference'),
    dispose() {
      if (disposed) return
      disposed = true
      for (const mount of [...mounts.values()]) void unbind(mount)
    },
  }
}

export function formValuesOf(response: unknown): JSONObject | undefined {
  if (!isPlainObject(response) || !isJSONValue(response)) return undefined
  return response as JSONObject
}

export const WORKSPACE = '/tmp/hello-workspace'

export async function callJson(baseUrl: string, path: string, options: { method?: string, body?: unknown, headers?: Record<string, string> } = {}): Promise<{ status: number, body: any }> {
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  let body: any = null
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
 * 给一个可能永远不返回的等待加上时限：契约测试宁可失败，也不要挂住。
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>|undefined
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, guard]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/**
 * 从 SSE 流里读一条 `data:` 事件（注释行与心跳跳过）。
 */
export async function readSseEvent(reader: ReadableStreamDefaultReader<Uint8Array>, state: { buffer: string }): Promise<Record<string, any>> {
  const decoder = new TextDecoder()
  for (;;) {
    const index = state.buffer.indexOf('\n\n')
    if (index >= 0) {
      const chunk = state.buffer.slice(0, index)
      state.buffer = state.buffer.slice(index + 2)
      if (chunk.startsWith('data: ')) return JSON.parse(chunk.slice(6))
      continue
    }
    const { done, value } = await reader.read()
    if (done) throw new Error('SSE 连接提前结束')
    state.buffer += decoder.decode(value, { stream: true })
  }
}

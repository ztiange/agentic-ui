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

export { readSseEvent } from '../../src/testing/form.ts'

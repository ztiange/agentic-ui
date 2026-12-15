import { createFormSessionClient } from '../form/browser.ts'
import { PROTOCOL_VERSION } from '../protocol.ts'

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

export async function connectFormClient(url: string, sessionId: string) {
  const client = createFormSessionClient(sessionId, { prefix: url + '/agentic' })
  const controller = new AbortController()
  const response = await fetch(
    url + '/agentic/events?sessionId=' + encodeURIComponent(sessionId) +
    '&connectionId=' + encodeURIComponent(client.connectionId) +
    '&protocol=' + PROTOCOL_VERSION,
    { signal: controller.signal },
  )
  if (!response.ok || !response.body) {
    client.dispose()
    controller.abort()
    throw new Error('表单事件连接失败 HTTP ' + response.status)
  }
  const reader = response.body.getReader()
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
  return { client, close }
}

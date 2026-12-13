import { AgenticError, CODES } from './protocol.ts'

const MAX_BODY_BYTES = 64 * 1024

export function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AgenticError(400, CODES.badRequest, `缺少 ${name}`)
  }
  return value.trim()
}

export function toAgenticError(error: unknown, fallbackCode: string, fallbackMessage: string): AgenticError {
  if (error instanceof AgenticError) return error
  return new AgenticError(500, fallbackCode, `${fallbackMessage}：${String( (error as any)?.message ?? error)}`)
}

export function sendJson(res: any, status: number, payload: unknown) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' })
  res.end(body)
}

export function sendError(res: any, error: unknown) {
  const failure = toAgenticError(error, CODES.domainError, '请求失败')
  sendJson(res, failure.status, { ok: false, code: failure.code, message: failure.message, data: failure.data })
}

export function methodNotAllowed(res: any, allowed: string) {
  res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: allowed })
  res.end(JSON.stringify({ ok: false, code: CODES.methodNotAllowed, message: `方法不允许，允许：${allowed}`, data: null }))
}

export async function readJsonBody(req: any): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      // 把超限的请求体读到硬上限再抛：直接抛会让连接被重置，客户端只看到网络错误，看不到 413
      const drainCap = MAX_BODY_BYTES * 16
      for await (const rest of req) {
        size += rest.length
        if (size > drainCap) break
      }
      throw new AgenticError(413, CODES.badRequest, '请求体过大')
    }
    chunks.push(Buffer.from(chunk))
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AgenticError(400, CODES.badRequest, '请求体必须是 JSON 对象')
    }
    return parsed
  } catch (error) {
    if (error instanceof AgenticError) throw error
    throw new AgenticError(400, CODES.badRequest, '请求体不是合法 JSON')
  }
}

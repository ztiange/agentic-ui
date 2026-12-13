/** 会话 id 太长：只显示尾段，便于在日志里对上。 */
export function short(id: string): string {
  return id.length <= 10 ? id : `…${id.slice(-8)}`
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

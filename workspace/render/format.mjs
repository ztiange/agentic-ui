// @ts-check
/**
 * ISO 时点 → 本地时分秒；解析不了就显示破折号。
 * @param {unknown} iso
 * @returns {string}
 */
export function clockOf(iso) {
  const date = new Date(String(iso ?? ''))
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('zh-CN', { hour12: false })
}

/**
 * 会话/命令 id 太长：只显示尾段，便于在日志里对上。
 * @param {unknown} id
 * @returns {string}
 */
export function short(id) {
  const text = String(id ?? '')
  return text.length <= 10 ? text : `…${text.slice(-8)}`
}

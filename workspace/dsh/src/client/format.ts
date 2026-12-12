/**
 * React 集成壳的格式化小工具：与 `workspace/render/format.mjs` 同一套规则，
 * 但这里必须返回 React 能渲染的值（字符串），所以不能直接复用 DOM 侧模块。
 *
 * 规则只有一条是业务性的：数字可能是 null（停牌、接口没给），显示成「—」，不编一个值。
 */

/** 事件里的数字一律收成有限数字或 null；界面上 null 显示「—」。 */
export function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function fixed(value: number | null): string {
  return value === null ? '—' : value.toFixed(2)
}

export function signed(value: number | null, suffix = ''): string {
  if (value === null) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}${suffix}`
}

/** A 股习惯：红涨绿跌。返回的是样式类名。 */
export function trendOf(change: number | null): string {
  if (change === null || change === 0) return 'hw-flat'
  return change > 0 ? 'hw-up' : 'hw-down'
}

export function clockOf(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('zh-CN', { hour12: false })
}

/** 会话 id 太长：只显示尾段，便于在日志里对上。 */
export function short(id: string): string {
  return id.length <= 10 ? id : `…${id.slice(-8)}`
}

export function readTextList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item !== '')
}

/** 字节数 → 人类可读大小；与 DOM 侧 `sizeOf` 同一口径。 */
export function sizeOf(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

/** ISO 时点 → 本地月-日 时:分；与 DOM 侧 `stampOf` 同一口径。 */
export function stampOf(iso: unknown): string {
  const date = new Date(String(iso ?? ''))
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

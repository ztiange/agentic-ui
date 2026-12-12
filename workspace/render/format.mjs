// @ts-check
/**
 * 数字与时点的显示口径：两个静态壳共用这一份。
 *
 * 为什么单独一层：同一个页面在「自建壳」与「DSH 独立壳」里出现时，涨跌的符号、空值的写法、
 * 时点的格式必须一致；各写一套的结果是同一个数字在两处长得不一样，而这种不一致最难被当成 bug。
 *
 * 这里只放纯函数，不碰 DOM —— 集成宿主（React）也可以按同一口径实现自己的薄格式化。
 */

/**
 * @param {unknown} value
 * @returns {value is number}
 */
export function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 两位小数；不是有限数字就显示破折号，不编值。
 * @param {unknown} value
 * @returns {string}
 */
export function fixed(value) {
  return isNumber(value) ? value.toFixed(2) : '—'
}

/**
 * 带符号的两位小数：涨为 `+`，跌为 `-`（负数自带），空值为破折号。
 * @param {unknown} value
 * @param {string} [suffix] 例如 `%`
 * @returns {string}
 */
export function signed(value, suffix = '') {
  if (!isNumber(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}${suffix}`
}

/**
 * 涨跌方向 → 样式名。平盘与空值都算持平，不给颜色。
 * @param {unknown} change
 * @returns {'up'|'down'|'flat'}
 */
export function trendOf(change) {
  if (!isNumber(change) || change === 0) return 'flat'
  return change > 0 ? 'up' : 'down'
}

/**
 * 成交额：亿 / 万；不够一万就给整数。单位由这里统一，界面不再记第二种口径。
 * @param {unknown} value
 * @returns {string}
 */
export function amountOf(value) {
  if (!isNumber(value)) return '—'
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)} 万`
  return value.toFixed(0)
}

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

/**
 * 字节数 → 人类可读大小；不是有限数字就显示破折号。
 * @param {unknown} value
 * @returns {string}
 */
export function sizeOf(value) {
  if (!isNumber(value)) return '—'
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

/**
 * ISO 时点 → 本地月-日 时:分；解析不了就显示破折号。
 * @param {unknown} iso
 * @returns {string}
 */
export function stampOf(iso) {
  const date = new Date(String(iso ?? ''))
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * 事件里的字符串数组：只留非空字符串。
 * @param {unknown} raw
 * @returns {string[]}
 */
export function readTextList(raw) {
  if (!Array.isArray(raw)) return []
  return raw.filter((item) => typeof item === 'string' && item !== '')
}

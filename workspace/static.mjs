// @ts-check
/**
 * 静态托管：一个前缀 + 一张目录白名单，根是 agentic-ui/ 项目目录。
 *
 * 浏览器只需要两样东西：壳（`workspace/ui/`）与它 import 的 view 模块
 * （`plugins/<plugin>/view.mjs` 与 `workspace/render/`）。
 * 白名单是**一级目录 + 扩展名级**，不是逐文件清单：放行目录里的 `dsh/*.js`、数据模块 `.mjs`
 * 也能被读到（只读、无密钥、无副作用）；`node_modules/`、点目录与被拒扩展名不对外。
 *
 * 所有路径先解码、再解析、再核对仍在项目根内：`..` 与 `%2e%2e` 都在这里被挡掉。
 * 宿主只注册一个 `/examples` 前缀，加插件不需要再加路由、也不用登记 —— 新插件目录落在 `plugins/` 下即可读。
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/** 静态根：agentic-ui/ 项目目录（本文件在 `workspace/` 下）。 */
const ROOT = fileURLToPath(new URL('../', import.meta.url))
/** 浏览器可读的一级目录：宿主侧（壳、共享渲染层）与页面插件。 */
const ALLOWED = new Set(['workspace', 'plugins'])
const MIME = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
})

/**
 * `/examples` 前缀的处理器：宿主直接用它注册路由。
 * @param {any} req
 * @param {any} res
 */
export async function serveExamples(req, res) {
  const url = new URL(String(req.url ?? '/'), 'http://localhost')
  const file = fileOf(url.pathname)
  if (file === null) {
    sendNotFound(res, url.pathname)
    return
  }
  try {
    const buffer = await readFile(file)
    const ext = file.slice(file.lastIndexOf('.'))
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    res.end(buffer)
  } catch {
    sendNotFound(res, url.pathname)
  }
}

/**
 * 路径 → 磁盘文件。不可读的路径返回 null，不区分「越界」与「不存在」。
 * @param {string} pathname
 * @returns {string|null}
 */
function fileOf(pathname) {
  const rest = pathname.replace(/^\/examples\/?/, '')
  if (rest === '') return null
  /** @type {string} */
  let decoded
  try {
    decoded = decodeURIComponent(rest)
  } catch {
    return null
  }
  if (decoded.endsWith('/')) decoded += 'index.html'
  const segments = decoded.split('/')
  // 白名单只看第一段；点目录与 node_modules 不进浏览器
  if (!ALLOWED.has(segments[0])) return null
  if (segments.some((segment) => segment === '' || segment.startsWith('.') || segment === 'node_modules')) return null
  const file = fileURLToPath(new URL(decoded, new URL('../', import.meta.url)))
  // 目录穿越：解析后的路径必须还在项目根里
  if (!file.startsWith(ROOT)) return null
  return file
}

/**
 * @param {any} res
 * @param {string} pathname
 */
function sendNotFound(res, pathname) {
  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ ok: false, code: 'not-found', message: `没有 ${pathname}` }))
}

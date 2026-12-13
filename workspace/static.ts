import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'

// 组件已打包。浏览器只需要两个页面、共享挂载代码和组件包。
const assets = new Map([
  ['ui/index.html', 'text/html'],
  ['ui/live.html', 'text/html'],
  ['ui/app.js', 'text/javascript'],
  ['ui/style.css', 'text/css'],
  ['render/views.mjs', 'text/javascript'],
  ['render/format.mjs', 'text/javascript'],
  ['build/views.js', 'text/javascript'],
])

export async function serveExamples(req: IncomingMessage, res: ServerResponse) {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost')
  const prefix = '/examples/workspace/'
  const path = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : ''
  const type = assets.get(path)
  if (type) {
    try {
      const buffer = await readFile(new URL(path, import.meta.url))
      res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' })
      res.end(buffer)
      return
    } catch {
      // 未构建的文件和未声明的资源统一返回 404。
    }
  }
  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ ok: false, code: 'not-found', message: `没有 ${pathname}` }))
}

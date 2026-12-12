// @ts-check
/**
 * 浏览器侧的 view 清单：加一个页面时，这里加一行。
 *
 * 这个文件只 import 各插件的 view 模块，不 import 框架 —— 它会被浏览器按原样加载，
 * 拉进任何 Node 才有的东西（crypto、fs）都会让整页白屏。
 *
 * `DEMO_UTTERANCES` 只给自建壳（`ui/index.html`）用：那里没有模型，按钮代替
 * 「用户在对话里说了什么 + 模型取出的入参」。真宿主里这一跳由模型完成。
 */
import { helloView } from '../plugins/hello-world/view.mjs'
import { quotesView } from '../plugins/quotes/view.mjs'
import { filesView } from '../plugins/files/view.mjs'

/** ↓ 加一个页面：加一行 */
export const VIEWS = [helloView, quotesView, filesView]

/** 自建壳的演示按钮：只为登记里真有的面出，壳不替后端发明入口。 */
export const DEMO_UTTERANCES = [
  { surfaceId: 'hello.world', say: '打开 Hello World', args: {} },
  { surfaceId: 'market.quotes', say: '看下最新的上证指数', args: { symbols: ['上证指数'] } },
  { surfaceId: 'files.browse', say: '看看这个项目有哪些文件', args: {} },
]

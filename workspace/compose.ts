/** 开发页和 DSH 共用同一份启用清单和插件工厂。 */
import { fileURLToPath } from 'node:url'
import { createMockTickets } from './mock-tickets.ts'
import { loadPlugins } from './catalog.ts'

const createPlugins = await loadPlugins(new URL('./', import.meta.url))

/** 文件浏览插件的根：agentic-ui/ 项目目录（不依赖进程 cwd，dev 与 DSH 同一口径）。 */
const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))

/** 宿主的提示词与存储命名空间。 */
export const NAMESPACE = 'greet'

export interface DemoDomainOptions {
  /** 当前身份，默认 `E1001` */
  accountId?: string
  displayName?: string
  now?: () => number
  /** 行情读取；缺省走真实接口，测试注入桩 */
  loadQuotes?: (names: string[]) => Promise<import('../plugins/quotes/quotes.ts').QuoteSnapshot>
}


/**
 * 开发页和 DSH 共用的演示配置。宿主提供会话，插件只负责页面和查询。
 */
export function createDemoDomain(options: DemoDomainOptions = {}) {
  const accountId = options.accountId ?? 'E1001'
  const displayName = options.displayName ?? '张三'
  const now = options.now ?? (() => Date.now())

  const { tickets, tasks } = createMockTickets(accountId, now)
  return {
    tasks, now,
    namespace: NAMESPACE,
    identity: async () => ({ accountId, displayName }),
    plugins: createPlugins({ now, tickets, root: PROJECT_ROOT, loadQuotes: options.loadQuotes }),
  }
}

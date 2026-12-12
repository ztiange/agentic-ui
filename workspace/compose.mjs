// @ts-check
/**
 * 组合根：宿主唯一需要认识「有哪些页面」的地方。
 *
 * 加一个页面插件的主装配就两处，都在本目录：
 * 1. `compose.mjs` —— 把插件放进 `createDemoDomain()` 的列表（一行）；
 * 2. `views.mjs` —— 把它的 view 放进 `VIEWS`（一行）。
 *
 * 另有一处条件登记：要出现在 DSH 集成面板时 `dsh/src/client/views.tsx` 再加一条。
 * （浏览器资源不用登记：`static.mjs` 按一级目录放行 `workspace` 与 `plugins`，新插件目录自动可读。）
 * 完整步骤见 design/agentic-ui/plugin-architecture.md §6。
 *
 * 除此之外不改框架、不改已有插件，也不改任何壳里的分支。
 *
 * 域级设置（身份、任务清单、落锤）只有一份：会话绑定的是「一个账号 + 一条任务」，
 * 让每个插件各带一份会让绑定键与工具前缀分叉。
 */
import { fileURLToPath } from 'node:url'
import { AgenticError, CODES } from '../src/index.mjs'
import { TASK_ID, createHelloWorldPlugin } from '../plugins/hello-world/plugin.mjs'
import { createQuotesPlugin } from '../plugins/quotes/plugin.mjs'
import { createFilesPlugin } from '../plugins/files/plugin.mjs'

/** 文件浏览插件的根：agentic-ui/ 项目目录（不依赖进程 cwd，dev 与 DSH 同一口径）。 */
const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))

/** 命名空间：绑定键与工具名前缀都从它来（`greet_ui_hello_world`）。 */
export const NAMESPACE = 'greet'

/** 唯一那条假任务：框架的会话必须有任务身份，它不来自任何后端。 */
export const TASK = {
  id: TASK_ID,
  type: 'hello',
  title: 'Hello, world',
  status: 'open',
  since: '2026-12-12T00:00:00.000Z',
  target: { type: 'greeting', id: 'world' },
}

/**
 * @typedef {object} DemoDomainOptions
 * @property {string} [accountId] 当前身份，默认 `E1001`
 * @property {string} [displayName]
 * @property {() => number} [now]
 * @property {(names: string[]) => Promise<import('../plugins/quotes/quotes.mjs').QuoteSnapshot>} [loadQuotes] 行情读取；缺省走真实接口，测试注入桩
 */

/**
 * 组装 demo 域：面插件列表 + 域级设置。直接交给 `createAgenticHost({ plugins })`。
 * @param {DemoDomainOptions} [options]
 */
export function createDemoDomain(options = {}) {
  const accountId = options.accountId ?? 'E1001'
  const displayName = options.displayName ?? '张三'
  const now = options.now ?? (() => Date.now())

  return {
    namespace: NAMESPACE,
    identity: async () => ({ accountId, displayName }),
    tasks: {
      list: async () => [TASK],
      /** @param {string} taskId */
      detail: async (taskId) => {
        if (taskId !== TASK_ID) {
          throw new AgenticError(404, CODES.notFound, `Hello World 只有一条任务：${TASK_ID}`)
        }
        return {
          task: TASK,
          target: TASK.target,
          actions: [],
          blockedReason: 'Hello World 没有可办动作：它只演示「助手把界面转给 UI」',
          facts: { message: 'Hello, world' },
          asOf: new Date(now()).toISOString(),
        }
      },
    },
    fingerprintOf: (/** @type {any} */ task) => `${task.type}|${task.target?.id ?? ''}|${task.status ?? ''}`,
    /** 落锤属于域，不按面分派：这些面全是只读，被调到就明说。 */
    execute: async () => {
      throw new AgenticError(409, CODES.domainError, '这些面都没有落锤动作：只读')
    },
    // ↓ 加一个页面插件：加一行
    plugins: [
      createHelloWorldPlugin({ now }),
      createQuotesPlugin({ now, loadQuotes: options.loadQuotes }),
      createFilesPlugin({ root: PROJECT_ROOT }),
    ],
  }
}

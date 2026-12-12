// @ts-check
/**
 * Hello 插件：两个面（`hello.world` 零参数、`hello.person` 带姓名）。
 *
 * 它演示插件契约里最小的一档：只导航、不收草稿、不落锤。要显示的那句话随页面目标一起交给壳 ——
 * 「Hello，张三」不是壳里写死的，是模型把姓名放进工具参数、host 按登记校验后传下来的。
 *
 * 与 `plugins/quotes` 平级：每个插件都只回答自己那几个面，谁都不碰宿主的登记数组。
 */
import { AgenticError, CODES } from '../../src/index.mjs'

/** 唯一那条任务的 id。框架不假设它的形状，这里只是举一个不像业务主键的字符串。 */
export const TASK_ID = 'hello:world'
/** 零参数的面：打开就是一句固定的问候。 */
export const WORLD_SURFACE_ID = 'hello.world'
/** 带参数的面：姓名从工具入参来，不是壳里写死的。 */
export const PERSON_SURFACE_ID = 'hello.person'

/**
 * @typedef {object} HelloWorldOptions
 * @property {() => number} [now]
 */

/**
 * 面声明：一个零参数、一个带必填姓名。两个都只导航，不收草稿。
 * @type {import('../../src/registry.mjs').Surface[]}
 */
export const HELLO_SURFACES = [
  {
    id: WORLD_SURFACE_ID,
    title: 'Hello World',
    intent: '打开一个最小的问候界面：一句固定的话，没有任何参数。',
    kind: 'view',
    scope: 'page',
    params: [],
    draft: null,
    lands: '只读一面：没有任何落锤动作',
  },
  {
    id: PERSON_SURFACE_ID,
    title: '跟某人打个招呼',
    intent: '用户说「跟张三打个招呼」「向李四问好」这类话时，把对方的名字放进 name，界面显示一句带名字的问候。',
    kind: 'view',
    scope: 'page',
    params: [
      {
        name: 'name',
        type: 'string',
        description: '要打招呼的人的名字，从用户那句话里取，例如「张三」。',
        required: true,
        maxLength: 40,
      },
    ],
    draft: null,
    lands: '只读一面：没有任何落锤动作',
  },
]

/**
 * 建 Hello 插件。
 * @param {HelloWorldOptions} [options]
 * @returns {import('../../src/plugin.mjs').SurfacePlugin}
 */
export function createHelloWorldPlugin(options = {}) {
  const now = options.now ?? (() => Date.now())
  /** 这个面被打开过几次：用它证明「同一面可以反复打开」，每次带自己的序号。 */
  let opens = 0

  return {
    id: 'hello-world',
    surfaces: HELLO_SURFACES,
    /** 面 → 页面目标；要显示的那句话随目标一起交给壳。参数已由 host 按登记清洗过。 */
    resolveTarget: async ({ surface, params }) => {
      opens += 1
      if (surface.id === WORLD_SURFACE_ID) {
        return { kind: 'page', view: 'hello', params: { message: 'Hello, world', opens, at: new Date(now()).toISOString() } }
      }
      // host 的 required 校验已经把空串挡在外面；到这里还是空，说明登记与校验分叉了，如实报错
      const name = typeof params?.name === 'string' ? params.name : ''
      if (name === '') {
        throw new AgenticError(400, CODES.badRequest, `「${surface.id}」必须带 name：host 没有兜住必填校验`)
      }
      return {
        kind: 'page',
        view: 'hello',
        params: { message: `Hello，${name}`, name, opens, at: new Date(now()).toISOString() },
      }
    },
  }
}

import { definePlugin, defineView, string } from '../../src/index.ts'
import { greeting } from './schema.ts'

export const WORLD_SURFACE_ID = 'hello.world'
export const PERSON_SURFACE_ID = 'hello.person'

export interface HelloWorldOptions {
  now?: () => number
}

export function createHelloWorldPlugin({ now = Date.now }: HelloWorldOptions = {}) {
  let opens = 0
  const metadata = () => ({ opens: ++opens, at: new Date(now()).toISOString() })
  return definePlugin({
    id: 'hello-world',
    surfaces: {
      [WORLD_SURFACE_ID]: defineView({
        title: 'Hello World',
        intent: '打开一个最小的问候界面，显示固定的问候语。',
        input: {},
        output: greeting,
        view: 'hello',
        resolve: () => ({ message: 'Hello, world', ...metadata() }),
      }),
      [PERSON_SURFACE_ID]: defineView({
        title: '跟某人打个招呼',
        intent: '用户希望向某个人问好时，显示带名字的问候。',
        input: { name: string().required().maxLength(40).describe('要打招呼的人的名字，例如张三') },
        output: greeting,
        view: 'hello',
        resolve: ({ name }) => ({ message: `Hello，${name}`, name, ...metadata() }),
      }),
    },
  })
}

export default createHelloWorldPlugin

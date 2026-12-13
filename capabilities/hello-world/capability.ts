import { defineCapability, defineTool } from '../../src/application.ts'
import { object, string } from '../../src/schema.ts'
import { greeting } from './schema.ts'

export const WORLD_SURFACE_ID = 'hello.world'
export const PERSON_SURFACE_ID = 'hello.person'
export function createHelloWorldCapability({ now = Date.now }: { now?: () => number } = {}) {
  let opens = 0
  const metadata = () => ({ opens: ++opens, at: new Date(now()).toISOString() })
  const common = { kind: 'view', rendererId: 'hello', dataSchema: greeting } as const
  return defineCapability({
    id: 'hello-world',
    tools: [
      defineTool({
        id: 'greet_ui_hello_world',
        description: '打开一个最小的问候界面，显示固定的问候语。',
        resolver: { input: object({}), output: greeting,
          resolve: () => ({ data: { message: 'Hello, world', ...metadata() } }) },
        surface: { ...common, id: WORLD_SURFACE_ID, title: 'Hello World' },
        toAgent: data => ({ message: data.message }),
      }),
      defineTool({
        id: 'greet_ui_hello_person',
        description: '用户希望向某个人问好时，显示带名字的问候。',
        resolver: {
          input: object({ name: string().required().maxLength(40).describe('要打招呼的人的名字，例如张三') }),
          output: greeting,
          resolve: ({ name }) => ({ data: { message: 'Hello，' + name, name, ...metadata() } }),
        },
        surface: { ...common, id: PERSON_SURFACE_ID, title: '跟某人打个招呼' },
        toAgent: data => ({ message: data.message }),
      }),
    ],
  })
}
export default createHelloWorldCapability

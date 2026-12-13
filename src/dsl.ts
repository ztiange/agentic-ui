import { cleanDraft } from './draft.ts'
import { AgenticError, CODES } from './protocol.ts'
import { defineSurfacePlugin, type SurfacePlugin } from './plugin.ts'
import { object, type Shape, type InferFields, type Schema } from './schema.ts'
import { parametersOf, type Surface } from './registry.ts'

interface Query {
  name: string
  description: string
}

interface ViewDefinition {
  query?: Query
  surface: Omit<Surface, 'id'>
  view: string
  output: Schema
  resolve(params: Record<string, unknown>): Promise<Record<string, unknown>>
}

/** 输入先由运行时校验，输出在导航前校验。解析函数只处理页面数据。 */
export function defineView<I extends Shape, O extends Record<string, unknown>>(options: {
  title: string
  intent: string
  selection?: Surface['selection']
  /** 可选的纯查询工具。两条路径复用输入、取数和经过校验的 summary。 */
  query?: O extends { summary: string } ? Query : never
  /** 存量工具可先按旧规则清理无效项。清理后仍须通过契约。 */
  inputMode?: 'strict' | 'partial'
  input: I
  output: Schema<O>
  view: string
  resolve: (input: InferFields<I>) => NoInfer<O> | Promise<NoInfer<O>>
}): ViewDefinition {
  const schema = object(options.input)
  const inputSchema = options.inputMode === 'partial'
    ? { fields: schema.fields, parse: (raw: unknown) => schema.parse(cleanDraft(schema.fields, raw, 'partial')) }
    : schema
  if (!options.view?.trim()) throw new TypeError('缺少视图 ID')
  if (options.query && !options.output.fields.some(field =>
    field.name === 'summary' && field.type === 'string' && !field.nullable && (field.required || field.default !== undefined))) {
    throw new TypeError(`视图 ${options.view} 的文字查询需要字符串输出 summary`)
  }
  return {
    query: options.query,
    surface: {
      selection: options.selection, queryTool: options.query?.name,
      title: options.title, intent: options.intent,
      kind: 'view', scope: 'page', draft: null, lands: '只读',
      inputSchema, params: inputSchema.fields,
    },
    view: options.view,
    output: options.output,
    async resolve(params) {
      const raw = await options.resolve(params as InferFields<I>)
      try {
        return options.output.parse(raw)
      } catch (error) {
        throw new AgenticError(500, CODES.domainError,
          `视图 ${options.view} 输出无效，${error instanceof Error ? error.message : String(error)}`)
      }
    },
  }
}

/** 短名称自动加插件前缀。带点的完整 ID 用于沿用已发布的工具名。 */
export function definePlugin(options: {
  id: string
  surfaces: Record<string, ViewDefinition>
  readTools?: SurfacePlugin['readTools']
}): SurfacePlugin {
  const views = new Map<string, ViewDefinition>()
  const renderers: NonNullable<SurfacePlugin['renderers']> = Object.create(null)
  const surfaces = Object.entries(options.surfaces).map(([key, definition]) => {
    const id = key.includes('.') ? key : `${options.id}.${key}`
    const { view, output } = definition
    if (renderers[view] && JSON.stringify(renderers[view]?.fields) !== JSON.stringify(output.fields)) {
      throw new AgenticError(500, CODES.badPlugin, `视图 ${view} 的输出契约冲突`)
    }
    renderers[view] = output
    views.set(id, definition)
    return { id, ...definition.surface }
  })
  const readTools = [...(options.readTools ?? [])]
  for (const surface of surfaces) {
    const definition = views.get(surface.id)!
    if (!definition.query) continue
    readTools.push({
      ...definition.query,
      parameters: parametersOf(surface),
      async execute(args) {
        const params = parseInput(surface.inputSchema!, args)
        const { summary } = await definition.resolve(params)
        return { summary }
      },
    })
  }
  return defineSurfacePlugin({
    id: options.id,
    surfaces,
    renderers,
    readTools,
    async resolveTarget({ surface, params }) {
      const definition = views.get(surface.id)
      if (!definition) throw new AgenticError(400, CODES.unknownSurface, `未声明界面 ${surface.id}`)
      return { kind: 'page', view: definition.view, params: await definition.resolve(params) }
    },
  })
}

export function parseInput(schema: Schema, params: unknown) {
  try {
    return schema.parse(params)
  } catch (error) {
    throw new AgenticError(400, CODES.badDraft, `参数无效，${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 两端共享的数据契约。字段声明同时供 TypeScript、工具 Schema 和运行时使用。 */
import { cleanValue } from './draft.ts'
import { validateFieldList, type FieldSpec } from './registry.ts'

type Scalar = string | number | boolean
type Presence = 'optional' | 'required' | 'default'
type Spec = Omit<FieldSpec, 'name'>

export interface Field<T extends Scalar, P extends Presence = 'optional'> {
  readonly spec: Spec
  readonly presence: P
  describe(text: string): Field<T, P>
  required(): Field<T, 'required'>
  default(value: T): Field<T, 'default'>
  min(value: T extends number ? number : never): Field<T, P>
  max(value: T extends number ? number : never): Field<T, P>
  maxLength(value: T extends string ? number : never): Field<T, P>
}

function field<T extends Scalar, P extends Presence>(spec: Spec, presence: P): Field<T, P> {
  function update(change: Partial<Spec>) {
    return field<T, P>({ ...spec, ...change }, presence)
  }
  return {
    spec, presence,
    describe: description => update({ description }),
    required() {
      if (presence === 'default') throw new TypeError('带默认值的字段不能标记为必填')
      return field<T, 'required'>({ ...spec, required: true }, 'required')
    },
    default(value) {
      if (presence === 'required') throw new TypeError('必填字段不能设置默认值')
      return field<T, 'default'>({ ...spec, default: value }, 'default')
    },
    min: minimum => update({ minimum }),
    max: maximum => update({ maximum }),
    maxLength: maxLength => update({ maxLength }),
  }
}

export const string = (options: { trim?: false } = {}) =>
  field<string, 'optional'>({ type: 'string', description: '', ...options }, 'optional')
export const decimal = () => field<number, 'optional'>({ type: 'number', description: '' }, 'optional')
export const oneOf = <T extends string>(...values: T[]) =>
  field<T, 'optional'>({ type: 'string', description: '', enum: values }, 'optional')
export const integer = () => field<number, 'optional'>({ type: 'integer', description: '' }, 'optional')
export const boolean = () => field<boolean, 'optional'>({ type: 'boolean', description: '' }, 'optional')

interface Nullable<T extends Scalar> {
  spec: Spec
  presence: 'required'
  nullable: Field<T, 'optional'>
}

/** 必须明确返回值或 null，不能遗漏字段。 */
export function nullable<T extends Scalar>(item: Field<T, 'optional'>): Nullable<T> {
  return { nullable: item, presence: 'required', spec: { ...item.spec, required: true, nullable: true } }
}

interface Strings<P extends Presence> {
  spec: Spec
  presence: P
  describe(text: string): Strings<P>
  required(): Strings<'required'>
}

export function strings(item = string()): Strings<'optional'> {
  function list<P extends Presence>(presence: P, description: string): Strings<P> {
    return {
      presence,
      spec: { type: 'array', description, required: presence === 'required',
        items: { ...item.spec, name: 'item', description: item.spec.description || '字符串' } },
      describe: text => list(presence, text),
      required: () => list('required', description),
    }
  }
  return list('optional', '')
}

interface Rows<T extends Record<string, unknown>> {
  spec: Spec
  presence: 'required'
  item: Schema<T>
}

/** 严格的对象数组。逐项校验，错误项不能被静默丢弃。 */
export function rows<T extends Record<string, unknown>>(item: Schema<T>, minItems = 1, maxItems = 100): Rows<T> {
  return {
    item, presence: 'required',
    spec: {
      type: 'array', required: true, description: '', minItems, maxItems,
      items: { type: 'object', name: 'item', description: '条目', fields: item.fields },
    },
  }
}

export type Shape = Record<string, Field<Scalar, Presence> | Strings<Presence> | Nullable<Scalar> | Rows<Record<string, unknown>>>
type Value<F> = F extends Field<infer T, Presence> ? T :
  F extends Strings<Presence> ? string[] :
  F extends Nullable<infer T> ? T | null :
  F extends Rows<infer Row> ? Row[] : never
export type InferFields<S extends Shape> = {
  [K in keyof S as S[K]['presence'] extends 'optional' ? never : K]: Value<S[K]>
} & {
  [K in keyof S as S[K]['presence'] extends 'optional' ? K : never]?: Value<S[K]>
}

export interface Schema<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly fields: FieldSpec[]
  parse(raw: unknown): T
}
export type Infer<S extends Schema> = ReturnType<S['parse']>

function parseField(spec: FieldSpec, raw: unknown) {
  const result = cleanValue(spec, raw, 'whole')
  if (!result.present) throw new TypeError(`${spec.name} ${result.reason === 'invalid' ? result.detail : '不能为空'}`)
  return result.value
}

export function object<S extends Shape>(shape: S): Schema<InferFields<S>> {
  const fields = Object.entries(shape).map(([name, { spec }]) => ({
    ...spec, name, description: spec.description || name,
  }))
  validateFieldList(fields, '数据契约')
  for (const spec of fields) {
    if (spec.default !== undefined) spec.default = parseField(spec, spec.default) as Scalar
  }
  const keys = new Set(fields.map(f => f.name))
  return {
    fields,
    parse(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('需要对象')
      for (const key of Object.keys(raw)) {
        if (!keys.has(key)) throw new TypeError(`未声明的字段 ${key}`)
      }
      const source = raw as Record<string, unknown>
      const result: Record<string, unknown> = {}
      for (const spec of fields) {
        const field = shape[spec.name]
        const value = source[spec.name]
        if ('item' in field) {
          if (!Object.hasOwn(source, spec.name) || !Array.isArray(value) ||
              value.length < spec.minItems! || value.length > spec.maxItems!) {
            throw new TypeError(`${spec.name} 需要 ${spec.minItems} 到 ${spec.maxItems} 条数据`)
          }
          result[spec.name] = Array.from(value, entry => field.item.parse(entry))
        } else if (Object.hasOwn(source, spec.name)) {
          if (spec.type === 'array' && spec.items) {
            if (!Array.isArray(value)) throw new TypeError(`${spec.name} 必须是数组`)
            result[spec.name] = Array.from(value, entry => parseField(spec.items!, entry))
          } else result[spec.name] = parseField(spec, value)
        }
        else if (spec.default !== undefined) result[spec.name] = spec.default
        else if (spec.required) {
          const hint = spec.description === spec.name ? '' : `（${spec.description}）`
          throw new TypeError(`缺少必填字段 ${spec.name}${hint}`)
        }
      }
      return result as InferFields<S>
    },
  }
}

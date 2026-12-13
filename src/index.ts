/**
 * `agentic-ui` 的对外入口：契约的全部公开面。
 *
 * 分四层，依赖只向下：
 *
 * 1. `protocol` —— 线协议 v3：路由表、事件名、错误码、保留能力；
 * 2. `registry` + `draft` —— 界面登记与派生、草稿/材料的清洗；
 * 3. `ports` —— 两侧接缝：宿主端口（HostPort）与领域适配器（DomainAdapter）；
 * 4. `runtime` + `host` —— 把上面三者装配成可运行协调器；`invariants` 把契约变成可执行的检查。
 *
 * 框架不知道任何业务概念：领域只通过登记与适配器接入，宿主只通过端口接入。
 */

export {
  PROTOCOL_VERSION,
  ROUTE_PATHS,
  routesOf,
  EVENTS,
  IMPLEMENTED_EVENT_KINDS,
  NAVIGATION_STATUS,
  RESERVED,
  isReservedKind,
  AgenticError,
  CODES,
  correlationId,
} from './protocol.ts'

export {
  validateRegistry,
  validateFieldList,
  validateFieldSpec,
  surfaceOf,
  toolNameOf,
  jsonSchemaOf,
  parametersOf,
  describeSurface,
  uiToolSpecs,
  surfacePromptSection,
} from './registry.ts'

export { cleanDraft, cleanValue, draftFieldNames } from './draft.ts'

export type { SessionPolicy, SessionPort, UIHostPort, ReadTool } from './ports.ts'
export { validateDomainAdapter, validateHostPort, validateUIHostPort } from './ports.ts'

export type { Surface, SurfacePlugin, SurfacePluginsOptions } from './plugin.ts'
export { defineSurfacePlugin, composeSurfacePlugins } from './plugin.ts'

export { createAgenticUI, type AgenticUI, type AgenticUIOptions } from './runtime.ts'
export { createAgenticHost, createKeyedQueue, type AgenticHost, type AgenticHostOptions } from './host.ts'

export { INVARIANTS, verifyInvariants } from './invariants.ts'

export { definePlugin, defineView } from './dsl.ts'
export { string, strings, integer, decimal, nullable, oneOf, boolean, object, rows, type Infer, type Schema } from './schema.ts'

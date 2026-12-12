// @ts-check
/**
 * `agentic-ui` 的对外入口：契约的全部公开面。
 *
 * 分四层，依赖只向下：
 *
 * 1. `protocol` —— 线协议 v2：路由表、事件名、错误码、保留能力；
 * 2. `registry` + `draft` —— 界面登记与派生、草稿/材料的清洗；
 * 3. `ports` —— 两侧接缝：宿主端口（HostPort）与领域适配器（DomainAdapter）；
 * 4. `host` —— 把上面三者装配成可运行协调器；`invariants` 把契约变成可执行的检查。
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
} from './protocol.mjs'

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
} from './registry.mjs'

export { cleanDraft, cleanValue, draftFieldNames } from './draft.mjs'

export { validateDomainAdapter, validateHostPort } from './ports.mjs'

export { defineSurfacePlugin, composeSurfacePlugins } from './plugin.mjs'

export { createAgenticHost, createKeyedQueue } from './host.mjs'

export { INVARIANTS, verifyInvariants } from './invariants.mjs'

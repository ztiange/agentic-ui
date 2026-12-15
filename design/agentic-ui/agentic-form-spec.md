# Agentic Form 接入规范

草案 0.1 · 2026-12-14 · [设计索引](README.md) · [设计依据与交互示例](form-conversation.md) · [代码修改计划](agentic-form-plan.md)

**一个已有表单要支持会话协作，需要描述字段、读出当前值、校验建议，并在用户采用时安全地更新指定字段。** 这些能力可以由表单本身提供，也可以由适配器包装现有表单库。业务组件继续管理输入、校验、联动和提交。

本文约定 Form、宿主和 Runtime 的协作行为。文中的「必须」是接入验收条件，「可选」能力缺失时基础流程仍须可用。TypeScript 表达逻辑接口，其他语言或事件桥接可以提供等价行为。v4 通过可选能力 `formEditing: 1` 实现基础协作路径，开发页、工单与回访示例已接入；DSH 0.2.0-rc.2 原生发送尚无入队前异步读取钩子，当前以显式「引用当前表单」过渡。

## 1. 接口边界

| 参与方 | 必须提供的能力 |
|---|---|
| 业务能力 | 声明字段结构、可读范围、可建议范围和业务依赖。定义业务动作及其授权 |
| Form 或适配器 | 提供描述、读取、校验、条件更新四项能力。报告就绪、重置和销毁，或由宿主代报 |
| 宿主与 Runtime | 绑定当前实例，过滤权限，保留读取快照，管理建议和用户选择，核对冲突并反馈结果 |
| Agent | 通过 `getValues()` 读取，调用 `propose(changes)` 提议修改。不能直接调用适配器的写入接口 |

**`propose()` 属于 Runtime，`applyChanges()` 属于 Form。** 前者产生待处理建议，后者仅执行用户已经确认的修改。Form 无需理解模型、提示词或会话历史。本版采用用户确认模式。普通接入不要求统一状态容器、逐键上报、`dirty`、`editVersion` 或草稿接口。

## 2. Form 必须提供的接口

### 2.1 类型定义

```ts
type JSONValue = string | number | boolean | null | JSONObject | JSONValue[]
type JSONObject = { [key: string]: JSONValue }
type Path = string  // JSON Pointer，例如 /note、/participants/1/name

type FormDescriptor = {
  id: string
  title: string
  schema: JSONObject
  readable: Path[]
  suggestible: Path[]
  dependencies?: Record<Path, Path[]>
}

type PatchOp =
  | { op: 'add' | 'replace', path: Path, value: JSONValue }
  | { op: 'remove', path: Path }
type FormChanges = JSONObject | PatchOp[]

type Issue = { path?: Path, message: string }
type ValidationResult =
  | { valid: true, effects?: PatchOp[] }
  | { valid: false, issues: Issue[] }

type ExpectedValue =
  | { path: Path, exists: true, value: JSONValue }
  | { path: Path, exists: false }

type ApplyRequest = {
  bindingId: string
  requestId: string
  changes: FormChanges
  expected: ExpectedValue[]
}
type ApplyResult =
  | { state: 'applied', paths: Path[] }
  | { state: 'unchanged' }
  | { state: 'conflict', paths: Path[] }
  | { state: 'stale' }
  | { state: 'rejected', issues: Issue[] }

interface AgenticFormAdapter {
  describe(): FormDescriptor
  getValues(): Promise<JSONObject>
  validate(changes: FormChanges): Promise<ValidationResult>
  applyChanges(request: ApplyRequest): Promise<ApplyResult>
}
```

### 2.2 方法语义

| 方法 | 必须满足的行为 |
|---|---|
| `describe()` | 返回当前表单类型的描述。静态描述可以在注册时提供，由宿主实现此方法。`id` 标识表单类型，同一类型可多次打开 |
| `getValues()` | 等待正在进行的输入提交到组件状态后，一次读出当前完整的授权 JSON，包括未提交输入和未变字段。返回值必须与后续编辑隔离 |
| `validate(changes)` | 在当前内容的副本上校验候选结果，检查相关字段、依赖和联动。失败时指出原因。不得改动界面值、触发提交或产生业务副作用 |
| `applyChanges(request)` | 在当前实例中核对预期值和权限，重新校验，原子地应用已确认的增量。保留所有无关输入。返回实际结果，不能在仅收到请求时报告成功 |

`getValues()` 只返回字段树。字段标题、焦点、选区、错误和建议处理结果通过描述或独立上下文传递。日期、枚举等按 Schema 约定编码。空字符串、`null` 和字段缺失含义独立。尚未完成的输入不得被旧值、默认值或提交时的清洗结果替换。无法准确读取时应明确报错。

校验须允许分步填写。例如润色备注时，尚未选择分诊结果不应阻止这次修改。正式提交时仍按具体业务动作检查必填项。联动如果会改动其他可编辑字段，`validate()` 必须通过 `effects` 返回额外变化。Runtime 将这些变化合入候选修改，复核权限、展示差异并纳入用户确认。最终校验若产生未经确认的新变化，整批暂缓，重新展示差异。

### 2.3 字段与权限

- `schema` 使用 JSON Schema 描述编辑数据的类型、属性和约束。`readable` 和 `suggestible` 分别声明可读取、可建议的路径。宿主必须取声明范围与当前授权的交集，建议目标还必须当前可写并有可靠的原值依据。
- 路径按 JSON Pointer 解析。路径段中的 `~` 和 `/` 分别编码为 `~0` 和 `~1`。普通对象键按原始键名处理。拒绝根节点替换、未声明路径和无法解析的操作。
- 权限检查覆盖实际受影响的子树。不能通过设置父对象、替换数组或删除容器绕过子字段限制。未授权内容不得出现在模型可见的 Schema、值、事件、错误或冲突详情里。数组若经筛选，必须保证可见元素与真实目标可靠对应。
- `dependencies` 以修改目标为键，列出计算建议所依赖的其他路径。例如 `{"/budget":["/startDate","/endDate"]}` 表示预算依赖起止日期。空数组表示已知无额外依赖。依赖不明确时，若其他可能影响结果的内容发生变化，必须重读并重新生成，或经业务规则重新核实。

## 3. 事件与实例生命周期

宿主在挂载时生成 `bindingId`，将它与账户、会话和当前表单实例关联，并通过挂载上下文交给适配器。读取和校验调用也必须限定在该绑定内，异步返回时再次检查绑定是否有效。相同业务对象再次打开也要获得新绑定。编号由宿主管理，不要求模型生成或填写。

```ts
type FormEvent = { bindingId: string } & (
  | { type: 'ready' | 'reset' | 'dispose' }
  | { type: 'change', paths: Path[], source: 'user' | 'proposal' | 'form' }
  | { type: 'focus', path: Path | null }
  | { type: 'selection', path: Path, text: string }
  | { type: 'validation', issues: Issue[] }
  | { type: 'submitted', actionId: string }
)

type Subscribe = (listener: (event: FormEvent) => void) => () => void
```

订阅可以由适配器或宿主提供。宿主先订阅再挂载，或在订阅时补发当前就绪状态。解除订阅后停止投递。每个绑定内按发生顺序处理事件，丢弃旧绑定的迟到通知。

| 事件 | 要求 | 触发时机与处理 |
|---|---|---|
| `ready` | 必须 | 初始字段已可读取。此前不得读取或写入，重复通知不重复初始化 |
| `reset` | 必须 | 开始重置时使原绑定失效，清除快照、建议和待确认操作。重置完成后以新绑定发出 `ready` |
| `dispose` | 必须 | 关闭、卸载或替换表单时结束绑定，撤销待处理操作并解除订阅 |
| `change` | 可选 | 字段改变后报告路径和来源。根据需要刷新提示，不触发逐字模型调用 |
| `focus`、`selection` | 可选 | 帮助解释「这里」「这段」。选区按读取权限过滤，指代不明时先澄清 |
| `validation` | 可选 | 报告当前校验问题。没有此事件时仍需支持 `validate()` |
| `submitted` | 可选 | 仅在业务端已确认写入后报告动作。采用建议、提交请求已发送或等待确认均不能触发 |

缺少全部可选事件时，宿主仍可在消息发送和用户采用时主动读取。临时预览若保留原表单实例，不改变其绑定。若组件实际销毁再挂载，则按新实例处理。

## 4. 从读取到采用

### 4.1 获取快照并提出建议

1. 用户发送涉及表单的消息时，宿主调用 `getValues()`，按当前权限过滤结果，把结构、完整授权值和用户请求交给 Agent。读取失败时提示重试，不用旧草稿或空对象替代。
2. Runtime 在模型生成前保留不可变快照，并绑定本轮请求和当前实例。Agent 主动重读时获得新快照。并发请求各自关联原始读取，工具调用时不得用最新值替换旧依据。
3. Agent 调用 `propose(changes)`。Runtime 校验权限和操作，检查快照差异，调用 `validate()`。工作区展示候选修改或冲突。此时表单值保持原样。忽略建议只清除候选修改。
4. 用户点击采用时，Runtime 再次核验建议、绑定、授权和相关字段，构造 `ApplyRequest`。只有宿主可以把用户确认后的请求交给适配器。新建议取代旧建议时，旧的采用入口及尚未执行的确认请求失效。

### 4.2 增量格式

顶层对象表示按键设置。未出现的键保留，`null` 是值。对象或数组作为字段值时表示整体设置。局部修改嵌套结构或删除字段时，使用 JSON Patch 的 `add`、`replace`、`remove` 子集。`replace` 和 `remove` 要求目标存在。`add` 可新增对象属性、覆盖已有属性或向数组插入元素。按顺序在副本上执行，各项都通过后才能一次写入。拒绝空变更、非法路径、不支持的操作和违反权限的变化。

例如改座位并删除第二位同行人的可选备注。

```json
[
  { "op": "replace", "path": "/transportation/seat", "value": "一等座" },
  { "op": "remove", "path": "/participants/1/note" }
]
```

数组插入和删除会改变后续下标。必须核对受影响数组的结构和目标身份，最简单的实现是把整个相关数组加入预期值。数组发生增删或重排、无法确认原目标时返回冲突，不沿用旧下标写入。

### 4.3 冲突检查与写入

建议到达、用户采用时各检查一次。先核对绑定、权限和依赖，再比较目标路径的三个值。**原值**来自 Agent 实际读取的快照，**当前值**来自眼前的 Form，**建议值**由原快照应用增量后得到。按 JSON 内容比较，对象键顺序无关，数组顺序有关。

| 条件 | 处理 |
|---|---|
| 实例已结束、已重置或建议已被替换 | 停止处理，旧请求不得转向新实例 |
| 依赖值已变 | 重新计算或重新校验。无法确认建议仍成立时，重新读取并生成 |
| 当前值等于建议值 | 跳过该项，全部已满足时返回 `unchanged` |
| 当前值等于原值 | 允许应用该项，保留用户对其他字段的编辑 |
| 当前值与原值、建议值均不同 | 展示三个值，请用户选择保留当前内容或使用建议。未决定前不写入 |

`expected` 必须覆盖修改目标、依赖以及会被联动改写的字段。原本缺失的字段用 `exists: false` 表达。用户解决冲突后，以其最后核对过的当前值作为预期值。拒绝缺少必要预期值的请求。不得通过直接重读并替换预期值来消除冲突。

若写入不满足权限或校验要求，返回 `rejected`。适配器必须把最后一次比较和局部写入放在同一次不可分割的更新中。若校验需要等待，完成后重新核对。任何一项失败时整批不写。成功后只更新确认过的字段，迟到回执不能重建表单或覆盖后续手动输入。

### 4.4 结果与重试

| `ApplyResult.state` | 含义与下一步 |
|---|---|
| `applied` | 已完成局部更新，`paths` 是实际变化的路径。用户可继续编辑 |
| `unchanged` | 相关内容已满足建议，无需重复写入 |
| `conflict` | 预期值、依赖或数组目标发生变化。返回相关路径，重新展示差异 |
| `stale` | 绑定或确认已失效。丢弃旧请求，按需重新读取 |
| `rejected` | 权限、路径、材料或校验不通过。显示可公开的原因，保留原输入 |

Runtime 为一次确认分配 `requestId`。同一有效绑定中，同编号同内容的并发或重复请求只能执行一次，返回原结果。同编号不同内容必须拒绝。绑定失效优先于重试。超时后先核实原请求结果，不能换新编号重放数组插入。用户修改选择并再次确认后才产生新的请求。

`getValues()` 读取失败或通信中断时拒绝 Promise。校验不通过时返回 `valid: false` 和至少一条 `issues`，写入结果未知时不得报告成功。下一轮以重新读取的当前值为准，可附带上次建议的处理结果。业务提交继续走 Action、Executor 和业务端授权流程。`applied` 只表示编辑完成。

## 5. 工单接入示例

在 T-1001 的分诊待办中，用户可填写备注和分诊结果，Agent 只可建议备注。以下描述对应[现有工单字段](../../capabilities/tickets/schema.ts)。本例中润色只依赖备注本身。

```json
{
  "id": "ticket.detail",
  "title": "工单办理",
  "schema": {
    "type": "object",
    "properties": {
      "note": { "type": "string", "title": "办理备注", "maxLength": 500 },
      "decision": { "type": "string", "title": "分诊结果", "enum": ["accepted", "rejected"] }
    },
    "additionalProperties": false
  },
  "readable": ["/note", "/decision"],
  "suggestible": ["/note"],
  "dependencies": { "/note": [] }
}
```

用户填完后说「把办理备注改成请核对新抬头」。`getValues()` 返回两个字段，包括未提交的选择。

```json
{ "note": "待核实", "decision": "rejected" }
```

Agent 调用 `propose({ note: '请核对新抬头' })`。等待期间用户把分诊结果改成「受理」。用户采用后，Runtime 调用 `applyChanges()`，传入以下请求。

```json
{
  "bindingId": "ticket-form-7",
  "requestId": "accept-12",
  "changes": { "note": "请核对新抬头" },
  "expected": [{ "path": "/note", "exists": true, "value": "待核实" }]
}
```

适配器核实备注仍为「待核实」，只写入 `note`。返回 `{ "state": "applied", "paths": ["/note"] }`。下次 `getValues()` 应读到以下内容。

```json
{ "note": "请核对新抬头", "decision": "accepted" }
```

若用户同时把备注改成「周五前核实」，适配器返回 `{ "state": "conflict", "paths": ["/note"] }`，两个字段均保持用户输入。两种结果都不会新增业务备注或提交分诊。

## 6. 接入验收

在开发页和实际宿主中分别验证。允许直接调用适配器或通过等价的宿主桥接测试。以下项目全部通过，才具备本草案定义的基础编辑协作能力。

| 编号 | 操作 | 预期结果 |
|---|---|---|
| F01 | 不接入任何可选事件，未提交就发消息 | 读取完整授权值，包含最后一次输入和未改动字段 |
| F02 | 连续读取两次，中间手动修改 | 第一次快照保持原值，后一次反映新值。并发请求各自使用原快照 |
| F03 | 提议修改只读字段，或通过父对象覆盖受限字段 | 拒绝请求，不泄露隐藏值 |
| F04 | 校验不合法的增量或忽略有效建议 | 表单值和业务数据不变 |
| F05 | 等待建议期间手改无关字段 | 采用时保留手改内容，只更新确认过的路径 |
| F06 | 生成期间、建议展示后、异步校验期间分别手改同一字段 | 三种时机均能识别冲突，无静默覆盖 |
| F07 | 提议修改多个字段，其中一项失败或依赖变化 | 不发生部分写入，重新核对或生成 |
| F08 | 比较缺失字段与 `null`，或在数组重排后采用旧建议 | 区分两种空值语义，避免误改数组成员 |
| F09 | 重置、关闭或重开同一对象，再送达旧建议和回执 | 原绑定失效，旧操作不影响新表单 |
| F10 | 重试同一次数组插入，采用后继续手动填写 | 只插入一次，迟到回执不覆盖后续输入 |
| F11 | 在建议展示后撤销填写权限 | 采用时重新核验并拒绝写入 |
| F12 | 在未就绪时读取，或在读取时断开连接 | 明确失败，不能用空对象或旧值继续生成 |
| F13 | 采用建议后观察业务请求 | 不触发业务提交，只有用户发起业务动作才进入提交流程 |

## 7. 与现有实现的衔接

- [Form 定义](../../src/application.ts)在 `fields`、`agentFields`、`actions` 基础上增加 `readable`、`suggestible`、`dependencies`。声明 `readable` 的表单启用新路径：Runtime 注册 `form_get_values` 和 `form_propose`，拒绝旧 `draft` 参数与旧建议接口；未声明 `readable` 的旧插件继续使用 v4 草稿路径。字段 Schema 与权限由[目录](../../src/runtime/catalog.ts)和共享[表单核心](../../src/form/core.ts)在两端复核。
- [共享表单模块](../../src/form/)提供类型、JSON Pointer、字段投影、JSON Patch、三值比较和浏览器绑定桥接；[Runtime 协作模块](../../src/runtime/form-collab.ts)保存不可变快照，按绑定与连接定向请求，处理冲突、确认失效、幂等重试和清理。协议声明 `formEditing: 1`，独立路由 `/forms/bind`、`/forms/unbind`、`/forms/capture`、`/forms/reference`、`/forms/response`、`/forms/apply`、`/forms/dismiss` 与 [v4 基础路由](../../src/protocol.ts)分开。
- [工单组件](../../capabilities/tickets/client.tsx)保留本地输入，通过[适配器](../../capabilities/tickets/form.client.ts)接入 `formMount.register()`。`describe()`、`getValues()`、`validate()`、`applyChanges()` 与本地 store 共用同一份值；采用时只更新 `note`，保留未提交的分诊选择。运行时保留 [Action、Executor 与确认](../../src/runtime/forms.ts)，采用不触发业务写入，提交仍由用户发起。
- [开发页](../../workspace/render/views.mjs)与 [DSH 面板](../../workspace/dsh/src/client/index.tsx)共用[建议面板](../../src/client/form-editing.ts)和稳定实例键。开发页通过 `/dev/send`、`/dev/prompt` 和「引用当前表单」模拟发送时捕获；DSH 0.2.0-rc.2 的原生发送没有入队前钩子，[宿主入口](../../workspace/dsh/index.js)只对显式引用命中的下一条用户消息在 `agent/pre-step` 读取并绑定当前值，普通消息、取消和中断都会清理引用，不猜测关联。
- [外部回访应用](../../examples/dsh-tickets/src/renderers.tsx)通过 `formMount.register()` 接入无业务动作的表单，验证新旧插件可在同一运行时共存。旧 `settle('accepted')` 仍只服务于未迁移表单，不能视为 `applyChanges()`；兼容说明见[编辑接口第 7 节](form-conversation.md)。

宿主可选地保留编辑现场，业务也可独立定义「保存草稿」动作。两者都不构成基础接入要求。

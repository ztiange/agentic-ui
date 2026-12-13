// 由 scripts/build-client.mjs 生成，勿手改。
window.__ModuleLoader__.load({
  id: "dsh-agenticui-workspace",
  factory: (require) => {
    const module = { exports: {} }
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(index_exports);
var import_react9 = require("react");

// ../../src/protocol.ts
var PROTOCOL_VERSION = 4;
var ROUTE_PATHS = Object.freeze({
  status: "status",
  surfaces: "surfaces",
  events: "events",
  navigateAck: "navigate/ack",
  selection: "selection",
  workspace: "workspace",
  edit: "edit",
  proposalsSettle: "proposals/settle",
  submit: "submit",
  confirm: "confirm",
  back: "back",
  discard: "discard"
});
var EVENTS = Object.freeze({
  navigate: "navigate",
  selection: "selection-changed",
  proposal: "proposal",
  proposalSettled: "proposal-settled",
  changed: "workspace-changed",
  committed: "committed",
  focus: "session-focus"
});
var IMPLEMENTED_EVENT_KINDS = Object.freeze(Object.values(EVENTS));
var NAVIGATION_STATUS = Object.freeze(["applied", "inactive", "unavailable", "conflict"]);
var AgenticError = class extends Error {
  /** HTTP 状态码 */
  status;
  /** 稳定错误码（见 CODES） */
  code;
  /** 附加上下文（绝不放凭据） */
  data;
  constructor(status, code, message, data) {
    super(message);
    this.name = "AgenticError";
    this.status = status;
    this.code = code;
    this.data = data ?? null;
  }
};
var CODES = Object.freeze({
  staleWorkspace: "stale-workspace",
  sessionForbidden: "session-forbidden",
  navigationConflict: "navigation-conflict",
  /** 协议版本不匹配 */
  protocolMismatch: "protocol-mismatch",
  unknownTool: "unknown-tool",
  /** 登记里没有这个面 */
  unknownSurface: "unknown-surface",
  /** 这个面不收草稿，只能打开 */
  noDraft: "no-draft",
  /** 这个面没有声明可选中对象，不能「添加到对话」 */
  noSelection: "no-selection",
  /** 选中项形状不合法或超过面声明的上限 */
  badSelection: "bad-selection",
  /** 草稿形状不合法 */
  badDraft: "bad-draft",
  /** 草稿清洗后为空 */
  emptyProposal: "empty-proposal",
  /** 整单材料缺必填或格式不合法 */
  badMaterial: "bad-material",
  /** 服务端此刻没有给这个动作 */
  actionNotOffered: "action-not-offered",
  /** 任务此刻办不了 */
  taskBlocked: "task-blocked",
  /** 确认句柄无效、过期、已被使用或与本次动作对不上 */
  confirmationInvalid: "confirmation-invalid",
  /** 确认凭据缺失或无效 */
  confirmationUnavailable: "confirmation-unavailable",
  /** 缺会话身份 */
  noSession: "no-session",
  /** 缺导航 commandId */
  badCommandId: "bad-command-id",
  /** 请求体或参数不合法 */
  badRequest: "bad-request",
  /** 未知路径 */
  unknownRoute: "unknown-route",
  /** 方法不允许 */
  methodNotAllowed: "method-not-allowed",
  /** 宿主存储不可用 */
  storageUnavailable: "storage-unavailable",
  /** host 尚未就绪 */
  notReady: "not-ready",
  /** 领域后端不可达或返回了看不懂的东西 */
  domainError: "domain-error",
  /** 应用或能力定义的形状不合法（装配期） */
  badPlugin: "bad-plugin"
});

// ../../src/client.ts
var import_react = require("react");

// ../../src/draft.ts
function cleanDraft(fields2, raw, mode, options = {}) {
  const source = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (source === null && mode === "whole") {
    throw new AgenticError(400, CODES.badDraft, "材料必须是一个对象");
  }
  const clean = {};
  const invalidRequired = [];
  for (const field2 of fields2) {
    const result = cleanValue(field2, source === null ? void 0 : source[field2.name], mode);
    if (result.present) {
      clean[field2.name] = result.value;
      continue;
    }
    if (result.reason === "invalid" && mode === "whole") {
      throw new AgenticError(400, CODES.badMaterial, `${field2.name} ${result.detail}`);
    }
    if (field2.required === true && mode === "whole") {
      throw new AgenticError(400, CODES.badMaterial, `${field2.name} 必填`);
    }
  }
  if (mode === "partial") {
    for (const name2 of options.required ?? []) {
      if (Object.prototype.hasOwnProperty.call(clean, name2)) continue;
      const field2 = fields2.find((item) => item.name === name2);
      const declared = field2 !== void 0;
      const invalid2 = declared && source !== null && source[name2] !== void 0 && source[name2] !== null;
      invalidRequired.push(invalid2 ? `${name2} 不合法` : `${name2} 没给`);
    }
    if (invalidRequired.length > 0) {
      throw new AgenticError(400, CODES.badDraft, `草稿缺必填字段：${invalidRequired.join("、")}`);
    }
  }
  return clean;
}
function cleanValue(field2, value, mode) {
  if (value === null && field2.nullable) return { present: true, value: null };
  if (value === void 0 || value === null) return { present: false, reason: "absent" };
  switch (field2.type) {
    case "string": {
      if (typeof value !== "string") return invalid("必须是字符串");
      const text = field2.trim === false ? value : value.trim();
      if (text === "") return { present: false, reason: "absent" };
      if (field2.enum !== void 0 && !field2.enum.includes(text)) {
        return invalid(`只能是 ${field2.enum.join(" / ")}`);
      }
      if (field2.pattern !== void 0 && !new RegExp(field2.pattern).test(text)) {
        return invalid(`不满足格式 ${field2.pattern}`);
      }
      if (field2.maxLength !== void 0 && text.length > field2.maxLength) {
        if (mode === "whole") return invalid(`超过 ${field2.maxLength} 个字符`);
        return { present: true, value: text.slice(0, field2.maxLength) };
      }
      return { present: true, value: text };
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) return invalid(field2.type === "number" ? "必须是有限数字" : "必须是整数");
      if (field2.type === "integer" && !Number.isSafeInteger(value)) return invalid("必须是整数");
      if (field2.minimum !== void 0 && value < field2.minimum) return invalid(`不能小于 ${field2.minimum}`);
      if (field2.maximum !== void 0 && value > field2.maximum) return invalid(`不能大于 ${field2.maximum}`);
      if (field2.enum !== void 0 && !field2.enum.includes(value)) {
        return invalid(`只能是 ${field2.enum.join(" / ")}`);
      }
      return { present: true, value };
    }
    case "boolean": {
      if (typeof value !== "boolean") return invalid("必须是布尔值");
      return { present: true, value };
    }
    case "array": {
      if (!Array.isArray(value)) return invalid("必须是数组");
      if (field2.items === void 0) return invalid("登记缺少 items");
      const items = [];
      for (const [index, entry2] of value.entries()) {
        const result = cleanValue(field2.items, entry2, mode);
        if (result.present) {
          items.push(result.value);
          continue;
        }
        if (result.reason === "invalid" && mode === "whole") {
          return invalid(`第 ${index + 1} 项${result.detail}`);
        }
      }
      return { present: true, value: items };
    }
    case "object": {
      if (typeof value !== "object" || Array.isArray(value)) return invalid("必须是对象");
      if (field2.fields === void 0) return invalid("登记缺少 fields");
      if (mode === "whole") {
        return { present: true, value: cleanDraft(field2.fields, value, "whole") };
      }
      const nested = cleanDraft(field2.fields, value, "partial");
      return Object.keys(nested).length === 0 ? { present: false, reason: "absent" } : { present: true, value: nested };
    }
    default:
      return invalid("登记的字段类型未知");
  }
}
function invalid(detail) {
  return { present: false, reason: "invalid", detail };
}

// ../../src/registry.ts
var FIELD_TYPES = ["string", "integer", "number", "boolean", "array", "object"];
var FIELD_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
function validateFieldList(fields2, where) {
  if (!Array.isArray(fields2)) {
    throw new AgenticError(500, "bad-registry", `${where} 必须是数组`);
  }
  const names = /* @__PURE__ */ new Set();
  for (const field2 of fields2) {
    validateFieldSpec(field2, where);
    const name2 = field2.name;
    if (names.has(name2)) throw new AgenticError(500, "bad-registry", `${where} 里的字段名重复：${name2}`);
    names.add(name2);
  }
  return fields2;
}
function validateFieldSpec(field2, where) {
  if (field2 === null || typeof field2 !== "object" || Array.isArray(field2)) {
    throw new AgenticError(500, "bad-registry", `${where} 里的字段必须是对象`);
  }
  const spec = field2;
  const name2 = typeof spec.name === "string" ? spec.name : "";
  if (!FIELD_NAME_RE.test(name2)) {
    throw new AgenticError(500, "bad-registry", `${where} 里的字段名不合法：${String(spec.name)}`);
  }
  const at = `${where} 的字段 ${name2}`;
  if (typeof spec.description !== "string" || spec.description.trim() === "") {
    throw new AgenticError(500, "bad-registry", `${at} 必须有 description`);
  }
  if (!FIELD_TYPES.includes(spec.type)) {
    throw new AgenticError(500, "bad-registry", `${at} 的 type 必须是 ${FIELD_TYPES.join(" / ")}`);
  }
  if (spec.nullable !== void 0 && typeof spec.nullable !== "boolean") {
    throw new AgenticError(500, "bad-registry", `${at} 的 nullable 必须是布尔值`);
  }
  if (spec.trim !== void 0 && (spec.type !== "string" || typeof spec.trim !== "boolean")) {
    throw new AgenticError(500, "bad-registry", `${at} 的 trim 只适用于字符串且必须是布尔值`);
  }
  if (spec.enum !== void 0) {
    if (!Array.isArray(spec.enum) || spec.enum.length === 0) {
      throw new AgenticError(500, "bad-registry", `${at} 的 enum 必须是非空数组`);
    }
    if (spec.enum.some((entry2) => typeof entry2 !== "string" && typeof entry2 !== "number")) {
      throw new AgenticError(500, "bad-registry", `${at} 的 enum 只能是字符串或数字`);
    }
  }
  const { minimum, maximum } = spec;
  if (minimum !== void 0 || maximum !== void 0) {
    const valid = spec.type === "number" ? Number.isFinite : Number.isSafeInteger;
    if (spec.type !== "integer" && spec.type !== "number" || [minimum, maximum].some((n) => n !== void 0 && !valid(n)) || typeof minimum === "number" && typeof maximum === "number" && minimum > maximum) {
      throw new AgenticError(500, "bad-registry", `${at} 的整数范围不合法`);
    }
  }
  if (spec.maxLength !== void 0) {
    const maxLength = spec.maxLength;
    if (spec.type !== "string" || typeof maxLength !== "number" || !Number.isSafeInteger(maxLength) || maxLength <= 0) {
      throw new AgenticError(500, "bad-registry", `${at} 的 maxLength 只适用于 string，且必须是正整数`);
    }
  }
  if (spec.pattern !== void 0) {
    const pattern = spec.pattern;
    if (spec.type !== "string" || typeof pattern !== "string") {
      throw new AgenticError(500, "bad-registry", `${at} 的 pattern 只适用于 string`);
    }
    try {
      new RegExp(pattern);
    } catch {
      throw new AgenticError(500, "bad-registry", `${at} 的 pattern 不是合法正则：${pattern}`);
    }
  }
  if (spec.minItems !== void 0 || spec.maxItems !== void 0) {
    const { minItems: min, maxItems: max } = spec;
    if (spec.type !== "array" || typeof min !== "number" || typeof max !== "number" || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || max < min) {
      throw new AgenticError(500, "bad-registry", `${at} 的数组长度范围不合法`);
    }
  }
  if (spec.type === "array") {
    if (spec.items === void 0) throw new AgenticError(500, "bad-registry", `${at} 是 array，必须声明 items`);
    validateFieldSpec(spec.items, `${at} 的 items`);
  } else if (spec.items !== void 0) {
    throw new AgenticError(500, "bad-registry", `${at} 不是 array，不该有 items`);
  }
  if (spec.type === "object") {
    if (!Array.isArray(spec.fields) || spec.fields.length === 0) {
      throw new AgenticError(500, "bad-registry", `${at} 是 object，必须声明非空 fields`);
    }
    validateFieldList(spec.fields, `${at} 的 fields`);
  } else if (spec.fields !== void 0) {
    throw new AgenticError(500, "bad-registry", `${at} 不是 object，不该有 fields`);
  }
}

// ../../src/schema.ts
function field(spec, presence) {
  function update(change) {
    return field({ ...spec, ...change }, presence);
  }
  return {
    spec,
    presence,
    describe: (description) => update({ description }),
    required() {
      if (presence === "default") throw new TypeError("带默认值的字段不能标记为必填");
      return field({ ...spec, required: true }, "required");
    },
    default(value) {
      if (presence === "required") throw new TypeError("必填字段不能设置默认值");
      return field({ ...spec, default: value }, "default");
    },
    min: (minimum) => update({ minimum }),
    max: (maximum) => update({ maximum }),
    maxLength: (maxLength) => update({ maxLength })
  };
}
var string = (options = {}) => field({ type: "string", description: "", ...options }, "optional");
var decimal = () => field({ type: "number", description: "" }, "optional");
var oneOf = (...values) => field({ type: "string", description: "", enum: values }, "optional");
var integer = () => field({ type: "integer", description: "" }, "optional");
var boolean = () => field({ type: "boolean", description: "" }, "optional");
function nullable(item) {
  return { nullable: item, presence: "required", spec: { ...item.spec, required: true, nullable: true } };
}
function strings(item = string()) {
  function list(presence, description) {
    return {
      presence,
      spec: {
        type: "array",
        description,
        required: presence === "required",
        items: { ...item.spec, name: "item", description: item.spec.description || "字符串" }
      },
      describe: (text) => list(presence, text),
      required: () => list("required", description)
    };
  }
  return list("optional", "");
}
function rows(item, minItems = 1, maxItems = 100) {
  return {
    item,
    presence: "required",
    spec: {
      type: "array",
      required: true,
      description: "",
      minItems,
      maxItems,
      items: { type: "object", name: "item", description: "条目", fields: item.fields }
    }
  };
}
function parseField(spec, raw) {
  const result = cleanValue(spec, raw, "whole");
  if (!result.present) throw new TypeError(`${spec.name} ${result.reason === "invalid" ? result.detail : "不能为空"}`);
  return result.value;
}
function object(shape) {
  const fields2 = Object.entries(shape).map(([name2, { spec }]) => ({
    ...spec,
    name: name2,
    description: spec.description || name2
  }));
  validateFieldList(fields2, "数据契约");
  for (const spec of fields2) {
    if (spec.default !== void 0) spec.default = parseField(spec, spec.default);
  }
  const keys = new Set(fields2.map((f) => f.name));
  return {
    fields: fields2,
    parse(raw) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("需要对象");
      for (const key of Object.keys(raw)) {
        if (!keys.has(key)) throw new TypeError(`未声明的字段 ${key}`);
      }
      const source = raw;
      const result = {};
      for (const spec of fields2) {
        const field2 = shape[spec.name];
        const value = source[spec.name];
        if ("item" in field2) {
          if (!Object.hasOwn(source, spec.name) || !Array.isArray(value) || value.length < spec.minItems || value.length > spec.maxItems) {
            throw new TypeError(`${spec.name} 需要 ${spec.minItems} 到 ${spec.maxItems} 条数据`);
          }
          result[spec.name] = Array.from(value, (entry2) => field2.item.parse(entry2));
        } else if (Object.hasOwn(source, spec.name)) {
          if (spec.type === "array" && spec.items) {
            if (!Array.isArray(value)) throw new TypeError(`${spec.name} 必须是数组`);
            result[spec.name] = Array.from(value, (entry2) => parseField(spec.items, entry2));
          } else result[spec.name] = parseField(spec, value);
        } else if (spec.default !== void 0) result[spec.name] = spec.default;
        else if (spec.required) {
          const hint = spec.description === spec.name ? "" : `（${spec.description}）`;
          throw new TypeError(`缺少必填字段 ${spec.name}${hint}`);
        }
      }
      return result;
    }
  };
}

// ../../src/client.ts
async function workspaceRequest(path, sessionId, body) {
  const response = await fetch(path + (body ? "" : "?sessionId=" + encodeURIComponent(sessionId)), {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-agentic-protocol": String(PROTOCOL_VERSION) },
    body: body ? JSON.stringify({ ...body, sessionId }) : void 0
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.message || "工作区请求失败");
  return data;
}
function formActions(sessionId, form) {
  const stamp = { generation: form.generation, draftVersion: form.draftVersion };
  return {
    edit: (fields2) => workspaceRequest("/agentic/edit", sessionId, { ...stamp, fields: fields2 }),
    submit: (actionId, fields2) => workspaceRequest("/agentic/submit", sessionId, { ...stamp, fields: fields2, actionId, submissionId: crypto.randomUUID() }),
    settle: (outcome) => workspaceRequest("/agentic/proposals/settle", sessionId, { proposalId: form.proposal?.proposalId, outcome }),
    confirm: (confirmationId) => workspaceRequest("/agentic/confirm", sessionId, { confirmationId }),
    discard: () => workspaceRequest("/agentic/discard", sessionId, stamp)
  };
}
function defineRenderer(options) {
  if (!options.id.trim() || !options.component) throw new TypeError("视图需要 ID 和组件");
  return {
    id: options.id,
    examples: options.examples ?? [],
    schema: options.schema,
    render({ target, surface, sessionId, form }, context) {
      const data = options.schema.parse(target.params);
      return (0, import_react.createElement)(options.component, { data, form, surface, sessionId, surfaceSpec: context?.surfaceSpec, selected: context?.selected, saveSelection: context?.saveSelection });
    }
  };
}

// ../render/workspace.ts
function workspaceConnection(id, handlers) {
  let active = true;
  let sequence = 0;
  let loaded = false;
  let loading = false;
  let taskEnabled = false;
  const request = (path, body) => workspaceRequest(path, id, body);
  function fail(error) {
    if (active) handlers.error(String(error));
  }
  async function tasks() {
    const data = await request("/agentic-tasks");
    if (active) {
      taskEnabled = true;
      handlers.tasks(data);
    }
  }
  async function choose(params) {
    if (loading || !active) return;
    loading = true;
    try {
      const data = await request("/agentic-tasks", params);
      if (!active) return;
      if (data.sessionId && data.sessionId !== id) handlers.focus(data.sessionId);
      else await tasks();
    } catch (e) {
      fail(e);
    } finally {
      loading = false;
    }
  }
  async function refresh() {
    const start = ++sequence;
    const { current } = await request("/agentic/workspace");
    if (!active || sequence !== start) return;
    if (current || loaded) handlers.render(current ? { ...current, sessionId: id } : null);
    loaded = !!current;
  }
  return {
    connect(withTasks) {
      void refresh().catch(fail);
      if (withTasks) void tasks().catch(fail);
    },
    receive(event) {
      if (!active || event.sessionId !== id) return;
      if (event.kind === "session-focus") handlers.focus(event.nextSessionId);
      if (event.kind === "navigate") {
        sequence++;
        loaded = true;
        handlers.render(event);
      } else if (["committed", "workspace-changed", "proposal", "proposal-settled"].includes(event.kind)) {
        void refresh().catch(fail);
        if (taskEnabled && event.kind === "committed") void choose({ advance: true });
      }
    },
    choose,
    back: () => request("/agentic/back", {}).catch(fail),
    close() {
      active = false;
    }
  };
}

// src/client/format.ts
function short(id) {
  return id.length <= 10 ? id : `…${id.slice(-8)}`;
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

// src/client/views.tsx
var import_react5 = require("react");

// ../../capabilities/hello-world/schema.ts
var greeting = object({
  message: string().required(),
  name: string().maxLength(40),
  opens: integer().min(1).required(),
  at: string().required()
});

// ../../capabilities/hello-world/client.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var client_default = defineRenderer({
  id: "hello",
  schema: greeting,
  examples: [
    { surfaceId: "hello.world", say: "打开 Hello World", args: {} },
    { surfaceId: "hello.person", say: "跟张三打个招呼", args: { name: "张三" } }
  ],
  component({ data, surface, sessionId }) {
    return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "agentic-greeting", style: {
      display: "grid",
      gap: 6,
      padding: "18px 16px",
      border: "1px solid #bfe3d2",
      borderRadius: 10,
      color: "#163d34",
      background: "#fafdfb",
      overflowWrap: "anywhere"
    }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("strong", { style: { fontSize: 22, lineHeight: 1.3 }, children: data.message }),
      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { style: { fontSize: 11, color: "#596872" }, children: [
        surface,
        " · 会话 ",
        sessionId.slice(0, 8),
        " · 第 ",
        data.opens,
        " 次打开 · ",
        new Date(data.at).toLocaleTimeString("zh-CN")
      ] })
    ] });
  }
});

// ../../capabilities/weather/schema.ts
var day = object({
  date: string().required(),
  condition: string().required(),
  icon: string().required(),
  high: integer().min(-100).max(70).required(),
  low: integer().min(-100).max(70).required(),
  rain: integer().min(0).max(100).required(),
  wind: integer().min(0).max(500).required()
});
var fields = {
  city: string().required(),
  source: string().required(),
  updatedAt: string().required(),
  timezone: string().required(),
  days: rows(day, 1, 7)
};
var snapshot = object(fields);
var forecast = object({ ...fields, summary: string().required() });
function describeDay(item) {
  return `${item.date} ${item.condition} ${item.low} 至 ${item.high}°C，降水概率 ${item.rain}%`;
}

// ../../capabilities/weather/WeatherCard.tsx
var import_react2 = require("react");

// ../../capabilities/weather/style.client.ts
var css = `
.wf { flex:none; container-type:inline-size; background:white; color:#203454; border:1px solid #d9e3ef; border-radius:18px; overflow:hidden; font:14px/1.4 system-ui,sans-serif; font-variant-numeric:tabular-nums; text-align:left; box-shadow:0 6px 24px #213a6510 }
.wf * {box-sizing:border-box}
.wf .wf-hero {position:relative;isolation:isolate;padding:20px 22px;color:white;background:linear-gradient(125deg,#235798,#538cdb 60%,#99c6f2)}
.wf .wf-rain,.wf .wf-storm,.wf .wf-cloud,.wf .wf-fog {background:linear-gradient(125deg,#293f68,#5377aa 66%,#95b0d3)}
.wf-sky {width:31%;max-width:152px;position:absolute;right:5%;top:8%;z-index:-1;filter:drop-shadow(0 8px 10px #0c2f6225)}
.wf-hills {position:absolute;inset:auto 0 0;width:100%;height:45%;z-index:-2}
.wf-place {font-size:21px;font-weight:650;max-width:70%;overflow-wrap:anywhere}
.wf-place small {display:inline-block;font-size:10px;border:1px solid #ffffff70;padding:2px 5px;border-radius:5px;vertical-align:middle}
.wf-date,.wf-metrics {font-size:12px;margin-top:4px;color:#f2f7ff}
.wf-temp {margin:12px 0 10px;line-height:1.2}
.wf-temp b {font-size:46px;letter-spacing:-2px;font-weight:550}
.wf-temp span {font-size:24px;color:#dfecff}
.wf-temp strong {font-weight:500;margin-left:6px}
.wf-metrics,.wf-caption,.wf footer {display:flex;align-items:center;gap:12px}
.wf-metrics span+span {padding-left:12px;border-left:1px solid #ffffff66}
.wf-days {padding:12px}
.wf-caption,.wf footer {justify-content:space-between;color:#65728b;font-size:12px}
.wf-caption {padding:2px 10px 9px}
.wf-caption strong {color:#273952;font-size:14px}
.wf button.wf-row {width:100%;border:0;background:transparent;display:grid;grid-template-columns:32px 42px 28px 62px 34px 1fr 36px;gap:5px;align-items:center;padding:6px 10px;text-align:left;font:inherit;font-size:13px;color:#293d5d;cursor:pointer;border-radius:9px}
.wf button.wf-row:hover {background:#f3f6fc}
.wf button.wf-row[aria-pressed=true] {color:#194fbe;background:#eaf2ff}
.wf-row span:nth-child(2),.wf-low {font-size:12px;color:#65758e}
.wf-icon {width:28px;height:28px}
.wf-low,.wf-row strong:last-child {text-align:right}
.wf-track {position:relative;height:5px;border-radius:6px;background:#e3eaf4}
.wf-track i {position:absolute;top:0;height:100%;border-radius:6px;background:linear-gradient(90deg,#6daaf7,#f3c269);min-width:3px}
.wf footer {border-top:1px solid #edf1f6;padding:12px 18px;line-height:1.6;font-size:11px}
.wf footer a {color:#49678e;text-decoration:none}
.wf button.wf-add {background:#265bcb;color:white;cursor:pointer;padding:9px 12px;border-radius:9px;font-size:13px;white-space:nowrap;border:0}
.wf button.wf-add:hover {background:#194cae}
.wf p[role=alert] {margin:0;padding:0 14px 12px;color:#ae3740}
@container (max-width:390px) {
 .wf .wf-hero {padding:16px}
 .wf-days {padding:9px 6px}
 .wf button.wf-row {grid-template-columns:30px 36px 24px 29px 1fr 32px;gap:4px;padding:5px 7px;font-size:12px}
 .wf-row .wf-condition {display:none}
 .wf footer {padding:10px;gap:5px}
 .wf-temp b {font-size:38px}
 .wf-temp span {font-size:19px}
 .wf-icon {width:24px;height:24px}
 .wf-metrics {gap:7px;font-size:11px}
 .wf-metrics span+span {padding-left:7px}
 .wf button.wf-add {font-size:12px;padding:8px}
}
`;

// ../../capabilities/weather/WeatherCard.tsx
var import_jsx_runtime2 = require("react/jsx-runtime");
function Sky({ icon, large = false }) {
  const sun = icon === "sun" || icon === "partly";
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("svg", { "aria-hidden": "true", className: large ? "wf-sky" : "wf-icon", viewBox: "0 0 80 70", fill: "none", children: [
    sun && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("g", { transform: icon === "partly" ? "translate(9 -6) scale(.88)" : "", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("circle", { cx: "40", cy: "35", r: "27", fill: "#ffd066", opacity: ".26" }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("circle", { cx: "40", cy: "35", r: "19", fill: "#ffbb44" }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("circle", { cx: "39", cy: "33", r: "17", fill: "#ffdb72" }),
      Array.from({ length: 8 }, (_, i) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { d: "M40 5v4", stroke: "#ffbf54", strokeLinecap: "round", strokeWidth: "4", transform: `rotate(${45 * i} 40 35)` }, i))
    ] }),
    icon !== "sun" && /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("g", { transform: icon === "partly" ? "translate(0 13) scale(.92)" : "", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { fill: large ? "#c4ddfb" : "#92b4e3", d: "M23 43a12 12 0 0 1 0-24 19 19 0 0 1 36 3 11 11 0 0 1 1 22Z" }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { fill: large ? "#fff" : "#c3daf6", d: "M17 48a10 10 0 0 1 0-20 16 16 0 0 1 30-2 12 12 0 1 1 5 22Z" }),
      icon === "storm" && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { fill: "#ffbe44", d: "M39 37 27 54h9l-3 14 18-20h-9l6-11Z" }),
      icon === "rain" && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { d: "M25 53l-4 8m20-8-6 12m22-12-4 8", stroke: large ? "#cbeeff" : "#468afa", strokeWidth: "5", strokeLinecap: "round" }),
      icon === "snow" && [22, 39, 56].map((x) => /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("circle", { cx: x, cy: "57", r: "4", fill: "#84c4ed" }, x)),
      icon === "fog" && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { d: "M16 54h43m-30 8h31", stroke: "#b4c7dd", strokeWidth: "4", strokeLinecap: "round" })
    ] })
  ] });
}
function weekday(date) {
  return "周" + "日一二三四五六"[new Date(date).getUTCDay()];
}
function WeatherCard({ data, selected, saveSelection: saveSelection2 }) {
  const [index, setIndex] = (0, import_react2.useState)(0);
  const [busy, setBusy] = (0, import_react2.useState)(false);
  const [error, setError] = (0, import_react2.useState)("");
  const day2 = data.days[index];
  const min = Math.min(...data.days.map((d) => d.low));
  const range = Math.max(1, Math.max(...data.days.map((d) => d.high)) - min);
  const id = `${data.city}/${day2.date}`;
  const added = selected?.some((item) => item.id === id);
  async function toggle() {
    if (!saveSelection2 || busy) return;
    setBusy(true);
    setError("");
    try {
      await saveSelection2(added ? [] : [{ id, label: `${data.city} · ${describeDay(day2)}，最大风速 ${day2.wind} km/h` }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "选中失败");
    } finally {
      setBusy(false);
    }
  }
  const updated = new Date(data.updatedAt).toLocaleString("zh-CN", {
    timeZone: data.timezone,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const live = data.source === "Open-Meteo";
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("article", { className: "wf", "aria-label": data.city + "天气预报", children: [
    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("style", { children: css }),
    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("header", { className: "wf-hero wf-" + day2.icon, children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("svg", { className: "wf-hills", viewBox: "0 0 470 86", preserveAspectRatio: "none", "aria-hidden": "true", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { d: "M0 70Q112 17 256 52T470 8V86H0", fill: "#fff", opacity: ".12" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("path", { d: "M0 82Q100 65 199 72T370 54T470 46V86H0", fill: "#244aa1", opacity: ".15" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Sky, { icon: day2.icon, large: true }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "wf-place", children: [
        data.city,
        " ",
        !live && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("small", { children: "离线样例" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "wf-date", children: [
        day2.date.slice(5).replace("-", " 月 "),
        " 日 · ",
        weekday(day2.date)
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "wf-temp", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("b", { children: [
          day2.high,
          "°"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
          " / ",
          day2.low,
          "°"
        ] }),
        " ",
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: day2.condition })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "wf-metrics", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
          "降水概率 ",
          day2.rain,
          "%"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
          "最大风速 ",
          day2.wind,
          " km/h"
        ] })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "wf-days", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "wf-caption", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("strong", { children: [
          data.days.length,
          " 天预报"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: "最低 / 最高 · °C" })
      ] }),
      data.days.map((d, i) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "button",
        {
          type: "button",
          "aria-pressed": i === index,
          className: "wf-row",
          "aria-label": describeDay(d),
          onClick: () => {
            setIndex(i);
            setError("");
          },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("strong", { children: weekday(d.date) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { children: d.date.slice(5).replace("-", "/") }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Sky, { icon: d.icon }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "wf-condition", children: d.condition }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "wf-low", children: [
              d.low,
              "°"
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "wf-track", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("i", { style: {
              left: (d.low - min) / range * 100 + "%",
              right: (1 - (d.high - min) / range) * 100 + "%"
            } }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("strong", { children: [
              d.high,
              "°"
            ] })
          ]
        },
        d.date
      ))
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("footer", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { children: [
        live ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("a", { href: "https://open-meteo.com/", target: "_blank", rel: "noreferrer", children: "Open-Meteo ↗" }) : data.source,
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("br", {}),
        "当地 ",
        updated,
        " 获取"
      ] }),
      saveSelection2 && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("button", { type: "button", className: "wf-add", disabled: busy, onClick: () => void toggle(), children: busy ? "保存中…" : added ? "移出对话" : "＋ 加入对话" })
    ] }),
    error && /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { role: "alert", children: error })
  ] });
}

// ../../capabilities/weather/client.tsx
var client_default2 = defineRenderer({
  id: "weather.forecast",
  schema: forecast,
  examples: [{ surfaceId: "weather.forecast", queryTool: "weather_query", say: "上海未来七天天气怎么样", args: { city: "上海", days: 7 } }],
  component: WeatherCard
});

// ../../capabilities/quotes/schema.ts
var MAX_SYMBOLS = 8;
var quote = object({
  symbol: string().required(),
  code: string().required(),
  name: string().required(),
  price: nullable(decimal()),
  prevClose: nullable(decimal()),
  open: nullable(decimal()),
  high: nullable(decimal()),
  low: nullable(decimal()),
  change: nullable(decimal()),
  changePct: nullable(decimal()),
  volume: nullable(decimal()),
  amount: nullable(decimal()),
  tradedAt: nullable(string())
});
var board = object({
  source: string().required(),
  asOf: string().required(),
  defaulted: boolean().required(),
  requested: strings().required(),
  quotes: rows(quote, 1, MAX_SYMBOLS),
  unresolved: strings().required(),
  missing: strings().required(),
  skipped: strings().required(),
  opens: integer().min(1).required()
});

// ../../capabilities/quotes/client.tsx
var import_jsx_runtime3 = require("react/jsx-runtime");
var columns = ["名称 / 代码", "最新", "涨跌", "涨跌幅", "今开", "最高", "最低", "成交额"];
function price(value, signed = false, unit = "") {
  return value === null ? "—" : (signed && value > 0 ? "+" : "") + value.toFixed(2) + unit;
}
function amount(value) {
  if (value === null) return "—";
  if (value >= 1e8) return price(value / 1e8, false, "亿");
  if (value >= 1e4) return price(value / 1e4, false, "万");
  return value.toFixed(0);
}
function QuotesCard({ data }) {
  const notes = [
    data.unresolved.length ? "未识别 · " + data.unresolved.join("、") : "",
    data.missing.length ? "暂无数据 · " + data.missing.join("、") : "",
    data.skipped.length ? `仅查询前 ${MAX_SYMBOLS} 个，已跳过 ` + data.skipped.join("、") : ""
  ].filter(Boolean);
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("article", { className: "agentic-quotes", children: [
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("style", { children: styles }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("header", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("strong", { children: data.defaulted ? "行情快照 · 默认看板" : "行情快照" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("span", { children: [
        "行情时点 ",
        data.quotes[0].tradedAt ?? "—"
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { className: "aq-grid", children: /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("table", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("tr", { children: columns.map((title) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("th", { children: title }, title)) }) }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("tbody", { children: data.quotes.map((q) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("tr", { className: !q.change ? "" : q.change > 0 ? "aq-up" : "aq-down", children: [
        /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("td", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("strong", { children: q.name }),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("small", { children: q.symbol })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: price(q.price) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: price(q.change, true) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("b", { children: price(q.changePct, true, "%") }) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: price(q.open) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: price(q.high) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: price(q.low) }),
        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("td", { children: amount(q.amount) })
      ] }, q.symbol)) })
    ] }) }),
    notes.map((note2) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { children: note2 }, note2)),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("footer", { children: [
      data.source,
      " · 读取于 ",
      new Date(data.asOf).toLocaleTimeString("zh-CN", { hour12: false })
    ] })
  ] });
}
var client_default3 = defineRenderer({
  id: "quotes",
  schema: board,
  component: QuotesCard,
  examples: [{ surfaceId: "market.quotes", say: "看下最新的上证指数", args: { symbols: ["上证指数"] } }]
});
var styles = `
.agentic-quotes {container-type:inline-size;flex:none;overflow:hidden;background:#fff;border:1px solid #d9e3ef;border-radius:14px;color:#203454;font:13px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
.agentic-quotes header,.agentic-quotes footer {display:flex;flex-wrap:wrap;gap:3px 14px;justify-content:space-between;align-items:center;padding:14px 16px;background:#f4f7fc;color:#556887;font-size:11px}
.agentic-quotes header strong {font-size:15px;color:#203454}
.agentic-quotes .aq-grid {overflow:auto}
.agentic-quotes table {width:100%;border-collapse:collapse;white-space:nowrap;font-size:12px}
.agentic-quotes :is(th,td) {text-align:right;padding:12px 5px;border-top:1px solid #e9edf5}
.agentic-quotes th {font-size:11px;color:#617089;font-weight:500}
.agentic-quotes :is(th,td):first-child {text-align:left;padding-left:12px}
.agentic-quotes :is(th,td):last-child {padding-right:12px}
.agentic-quotes small {display:block;color:#64748b;font:11px/1.5 ui-monospace,monospace}
.agentic-quotes .aq-up {--tone:#c43543;--tint:#fff0ef}
.agentic-quotes .aq-down {--tone:#08795a;--tint:#e5f7ef}
.agentic-quotes td:nth-child(n+2):nth-child(-n+4) {color:var(--tone,inherit)}
.agentic-quotes b {background:var(--tint,#f1f4f9);border-radius:6px;padding:4px}
.agentic-quotes p {margin:0;padding:6px 12px;color:#874800;background:#fff8e6;font-size:12px;overflow-wrap:anywhere}
@container (max-width:530px) {
 .agentic-quotes :is(th,td):nth-child(n+5) {display:none}
 .agentic-quotes :is(th,td):nth-child(4) {padding-right:10px}
 .agentic-quotes :is(th,td) {padding:10px 3px}
}
`;

// ../../capabilities/files/client.tsx
var import_react3 = require("react");

// ../../capabilities/files/schema.ts
var MAX_ENTRIES = 200;
var entry = object({
  name: string({ trim: false }).required(),
  kind: oneOf("dir", "file").required(),
  rel: string({ trim: false }).required(),
  size: integer().min(0),
  modifiedAt: string()
});
var listing = object({
  root: string({ trim: false }).required(),
  rootPath: string({ trim: false }).required(),
  path: string({ trim: false }).required(),
  ext: strings().required(),
  entries: rows(entry, 0, MAX_ENTRIES),
  total: integer().min(0).required(),
  truncated: boolean().required(),
  at: string().required()
});

// ../../capabilities/files/style.client.ts
var styles2 = `
.agentic-files {container-type:inline-size;flex:none;overflow:hidden;border:1px solid #d9e3ef;border-radius:14px;background:#fff;color:#203454;font:13px/1.5 system-ui,sans-serif}
.agentic-files header,.agentic-files footer>div {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;color:#556887;font-size:12px}
.agentic-files header,.agentic-files footer {background:#f4f7fc;padding:13px 15px}
.agentic-files header strong {font-size:14px;color:#203454;overflow-wrap:anywhere}
.agentic-files p {margin:0;padding:12px;color:#556887}
.agentic-files p[role=alert] {color:#ad313b}
.agentic-files .af-scroll {max-height:46vh;overflow:auto}
.agentic-files table {width:100%;border-collapse:collapse;font-size:12px}
.agentic-files :is(th,td) {padding:9px 10px;white-space:nowrap;text-align:right;border-bottom:1px solid #edf1f6;color:#60718e}
.agentic-files th {position:sticky;top:0;background:white;font-weight:500;z-index:1}
.agentic-files :is(th,td):first-child {text-align:left;width:100%}
.agentic-files td:first-child {color:#203454}
.agentic-files label {display:flex;align-items:center;gap:7px;color:inherit;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.agentic-files label:has(input:enabled) {cursor:pointer}
.agentic-files svg,.agentic-files input.agentic-pick {flex:none;width:15px;height:15px;accent-color:#2454c7;padding:0;margin:0}
.agentic-files .agentic-in-chat {background:#eff6ff}
.agentic-files footer .af-chips {justify-content:flex-start;margin-top:10px}
.agentic-files button {cursor:pointer;font:inherit;border:0;border-radius:8px;background:#e1eaf9;color:#234a96;padding:5px 9px;overflow-wrap:anywhere}
.agentic-files button.agentic-add {background:#2454c7;color:white;padding:8px 12px}
.agentic-files button:disabled {opacity:.5;cursor:default}
.agentic-files button:enabled:hover {filter:brightness(.95)}
@container (max-width:420px) { .agentic-files :is(th,td):last-child {display:none} }
`;

// ../../capabilities/files/client.tsx
var import_jsx_runtime4 = require("react/jsx-runtime");
function size(bytes) {
  if (bytes === void 0) return "—";
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB";
  return bytes + " B";
}
function FileIcon({ folder }) {
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("svg", { "aria-hidden": "true", width: "16", height: "16", viewBox: "0 0 20 20", fill: "none", children: folder ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("path", { d: "M1 5a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z", fill: "#e1a442" }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("path", { d: "M4 2h8l4 4v12H4zM11 2v5h5M7 10h6m-6 3h5", stroke: "#6986b8", strokeWidth: "1.4", strokeLinejoin: "round" }) });
}
function FilesCard({ data, surfaceSpec, selected = [], saveSelection: saveSelection2 }) {
  const [picked, setPicked] = (0, import_react3.useState)([]);
  const [busy, setBusy] = (0, import_react3.useState)(false);
  const [error, setError] = (0, import_react3.useState)("");
  const selection = surfaceSpec?.selection;
  const selectable = !!selection && !!saveSelection2;
  const limit = selection?.max ?? 20;
  const idOf = (rel) => data.rootPath.replace(/\/+$/, "") + "/" + rel;
  const joined = new Set(selected.map((item) => item.id));
  const pending = picked.filter((rel) => !joined.has(idOf(rel)));
  async function save(items) {
    if (busy || !saveSelection2) return;
    if (items.length > limit) return setError(`最多加入 ${limit} 个文件，请先移除几项`);
    setBusy(true);
    setError("");
    try {
      await saveSelection2(items);
      setPicked([]);
    } catch (error2) {
      setError(error2 instanceof Error ? error2.message : "保存引用失败");
    } finally {
      setBusy(false);
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("article", { className: "agentic-files", children: [
    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("style", { children: styles2 }),
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("header", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("strong", { children: [
        data.root,
        " / ",
        data.path === "." ? "" : data.path + "/"
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { children: [
        data.total,
        " 项",
        data.truncated && ` · 仅显示前 ${data.entries.length} 项`
      ] })
    ] }),
    !!data.ext.length && /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("p", { children: [
      "筛选 .",
      data.ext.join(" / ."),
      " · 包含所有目录"
    ] }),
    !data.entries.length ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { children: "这个目录下没有匹配的条目" }) : /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { className: "af-scroll", children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("table", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("tr", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { children: "名称" }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { children: "大小" }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("th", { children: "修改时间" })
      ] }) }),
      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("tbody", { children: data.entries.map((entry2) => {
        const folder = entry2.kind === "dir";
        const added = joined.has(idOf(entry2.rel));
        const checked = picked.includes(entry2.rel);
        return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("tr", { className: added ? "agentic-in-chat" : "", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("label", { children: [
            selectable && !folder && /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
              "input",
              {
                type: "checkbox",
                className: "agentic-pick",
                checked: added || checked,
                disabled: busy || added || !checked && selected.length + pending.length >= limit,
                onChange: () => setPicked((current) => checked ? current.filter((rel) => rel !== entry2.rel) : [...current, entry2.rel])
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(FileIcon, { folder }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { children: [
              entry2.name,
              folder && "/"
            ] })
          ] }) }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { children: size(entry2.size) }),
          /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("td", { children: entry2.modifiedAt ? new Date(entry2.modifiedAt).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false
          }) : "—" })
        ] }, entry2.rel);
      }) })
    ] }) }),
    selectable && /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("footer", { children: [
      /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { children: [
          selected.length + pending.length,
          " / ",
          limit,
          " 个文件"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          "button",
          {
            type: "button",
            className: "agentic-add",
            disabled: busy || !pending.length,
            onClick: () => void save([...selected, ...pending.map((label) => ({ id: idOf(label), label }))]),
            children: busy ? "保存中…" : "添加到对话" + (pending.length ? `（${pending.length}）` : "")
          }
        )
      ] }),
      !!selected.length && /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "af-chips", children: [
        selected.map((item) => /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)(
          "button",
          {
            className: "agentic-chip",
            type: "button",
            disabled: busy,
            "aria-label": "移除 " + item.label,
            onClick: () => void save(selected.filter((other) => other.id !== item.id)),
            children: [
              item.label,
              " ×"
            ]
          },
          item.id
        )),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", disabled: busy, className: "agentic-chip-clear", onClick: () => void save([]), children: "清空" })
      ] })
    ] }),
    error && /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { role: "alert", children: error })
  ] });
}
var client_default4 = defineRenderer({
  id: "files",
  schema: listing,
  component: FilesCard,
  examples: [{ surfaceId: "files.browse", say: "看看这个项目有哪些文件", args: {} }]
});

// ../../capabilities/tickets/client.tsx
var import_react4 = require("react");

// ../../capabilities/tickets/schema.ts
var ticketInput = object({ ticketId: string().describe("工单号，例如 T-1001。已进入待办时可省略") });
var ticket = object({
  id: string().required(),
  title: string().required(),
  description: string().required(),
  notes: strings().required(),
  state: oneOf("pending", "accepted", "rejected").required()
});
var note = string().maxLength(500);
var decision = oneOf("accepted", "rejected");
var receipt = object({ id: string().required(), message: string().required() });

// ../../capabilities/tickets/client.tsx
var import_jsx_runtime5 = require("react/jsx-runtime");
function Editor({ sessionId, form }) {
  const actions = formActions(sessionId, form);
  const [note2, setNote] = (0, import_react4.useState)(String(form.draft.note ?? ""));
  const [decision2, setDecision] = (0, import_react4.useState)(String(form.draft.decision ?? ""));
  const [pending, setPending] = (0, import_react4.useState)();
  const [busy, setBusy] = (0, import_react4.useState)(false);
  const [message, setMessage] = (0, import_react4.useState)("");
  const fields2 = Object.entries({ note: note2, decision: decision2 }).filter(([, value]) => value.trim());
  async function run(request) {
    setBusy(true);
    setMessage("");
    try {
      const { result } = await request;
      setPending(result?.state === "pending" ? result : void 0);
      if (result?.reason) setMessage(result.reason);
    } catch (error) {
      setPending(void 0);
      setMessage(error instanceof Error ? error.message : "提交失败");
    } finally {
      setBusy(false);
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("fieldset", { disabled: busy, style: { display: "grid", gap: 10, border: 0, padding: 0, minWidth: 0 }, children: [
    form.proposal && /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { style: { background: "#edf4ff", padding: 12, borderRadius: 8 }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("strong", { children: "助手建议的备注" }),
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { children: String(form.proposal.payload.note) }),
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { onClick: () => run(actions.settle("accepted")), children: "采用" }),
      " ",
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { onClick: () => run(actions.settle("dismissed")), children: "忽略" })
    ] }),
    form.writable.includes("note") && /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("label", { children: [
      "办理备注",
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
        "textarea",
        {
          rows: 3,
          maxLength: 500,
          style: {
            display: "block",
            width: "100%",
            boxSizing: "border-box",
            border: "1px solid #bdcbd9",
            borderRadius: 7,
            padding: 9,
            font: "inherit"
          },
          value: note2,
          onChange: (event) => {
            setNote(event.target.value);
            setPending(void 0);
          }
        }
      )
    ] }),
    form.writable.includes("decision") && /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("label", { children: [
      "分诊结果　",
      /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
        "select",
        {
          value: decision2,
          onChange: (event) => {
            setDecision(event.target.value);
            setPending(void 0);
          },
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("option", { value: "", children: "请选择" }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("option", { value: "accepted", children: "受理" }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("option", { value: "rejected", children: "退回" })
          ]
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { style: { display: "flex", flexWrap: "wrap", gap: 6 }, children: [
      form.writable.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { onClick: () => run(actions.edit(Object.fromEntries(fields2))), children: "保存草稿" }),
      form.canDiscard && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { onClick: () => run(actions.discard()), children: "关闭表单" }),
      form.actions.map((action) => /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { onClick: () => run(actions.submit(
        action.actionId,
        Object.fromEntries(fields2.filter(([name2]) => action.writable.includes(name2)))
      )), children: action.label }, action.actionId))
    ] }),
    pending && /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { role: "alert", children: [
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { children: pending.summary }),
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { onClick: () => run(actions.confirm(pending.confirmationId)), children: "确认办理" }),
      " ",
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("button", { onClick: () => run(actions.edit(Object.fromEntries(fields2))), children: "取消" })
    ] }),
    message && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { role: "alert", style: { color: "#a33" }, children: message }),
    form.draftVersion > 0 && /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("small", { children: [
      "最近保存的草稿 · 第 ",
      form.draftVersion,
      " 版"
    ] })
  ] });
}
var client_default5 = defineRenderer({
  id: "ticket",
  schema: ticket,
  examples: [{ surfaceId: "ticket.detail", say: "查看工单 T-1001", args: { ticketId: "T-1001" } }],
  component({ sessionId, data, form }) {
    return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("article", { style: {
      display: "grid",
      gap: 12,
      padding: 16,
      border: "1px solid #dbe3ef",
      borderRadius: 12,
      background: "#fff",
      color: "#192d49",
      overflowWrap: "anywhere",
      fontSize: 14
    }, children: [
      /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("small", { style: { color: "#28684e" }, children: [
        data.id,
        "　·　",
        { pending: "待分诊", accepted: "已受理", rejected: "已退回" }[data.state]
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("strong", { style: { fontSize: 19 }, children: data.title }),
      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { children: data.description }),
      data.notes.map((note2, i) => /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { style: { borderLeft: "3px solid #95b7ee", paddingLeft: 8 }, children: note2 }, i)),
      form && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(Editor, { sessionId, form }, [sessionId, form.generation, form.draftVersion].join("-"))
    ] });
  }
});

// ../build/registry.ts
var groups = {
  "hello-world": [client_default].flat(),
  "weather": [client_default2].flat(),
  "quotes": [client_default3].flat(),
  "files": [client_default4].flat(),
  "tickets": [client_default5].flat()
};
var renderers = Object.values(groups).flat();

// src/client/registry.ts
function createRendererRegistry(builtins) {
  const applications = /* @__PURE__ */ new Map();
  const listeners2 = /* @__PURE__ */ new Set();
  let current = builtins;
  function refresh() {
    current = builtins.concat(...applications.values());
    for (const notify of listeners2) notify();
  }
  function registerRenderers2(id, group) {
    if (applications.has(id)) throw new Error("重复应用 " + id);
    const ids = new Set(current.map((item) => item.id));
    for (const renderer of group) {
      if (!renderer.id || typeof renderer.render !== "function") throw new Error("无效的视图 " + id);
      if (ids.has(renderer.id)) throw new Error("重复注册视图 " + renderer.id);
      ids.add(renderer.id);
    }
    const owned = group.slice();
    applications.set(id, owned);
    refresh();
    return () => {
      if (applications.get(id) !== owned) return;
      applications.delete(id);
      refresh();
    };
  }
  return {
    registerRenderers: registerRenderers2,
    snapshot: () => current,
    subscribe(notify) {
      listeners2.add(notify);
      return () => {
        listeners2.delete(notify);
      };
    }
  };
}

// src/client/views.tsx
var import_jsx_runtime6 = require("react/jsx-runtime");
var registry = createRendererRegistry(renderers);
var registerRenderers = registry.registerRenderers;
function useView(event) {
  const available = (0, import_react5.useSyncExternalStore)(registry.subscribe, registry.snapshot);
  return available.find((renderer) => renderer.id === event?.target?.view) ?? null;
}
function supportsStandalone(event) {
  return !event || renderers.some((renderer) => renderer.id === event?.target?.view);
}
function UnknownView(props) {
  const summary = props.event?.target?.params?.summary;
  if (typeof summary === "string") {
    return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "hw-unknown", children: [
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("strong", { children: "视图不可用，已显示文字摘要" }),
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { style: { whiteSpace: "pre-line" }, children: summary })
    ] });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "hw-unknown", children: [
    /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("strong", { children: "这个面没有对应的视图实现" }),
    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { children: [
      "面 ",
      String(props.event?.surface ?? "—"),
      " · view ",
      String(props.event?.target?.view ?? "—")
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { children: [
      "会话 ",
      short(String(props.event?.sessionId ?? ""))
    ] })
  ] });
}
var VIEW_STYLES = `
.hw-chips-label { font-size: 10px; color: #6b7684; }
.hw-chip { max-width: 100%; overflow-wrap: anywhere; display: inline-flex; align-items: center; gap: 2px; padding: 2px 4px 2px 8px; border: 1px solid #bfe3d2; border-radius: 999px; background: #f0f9f4; font-size: 11px; }
.hw-chip-x { padding: 0 4px; border: none; background: none; color: #6b7684; font-size: 12px; line-height: 1; cursor: pointer; }
.hw-chip-x:hover:not(:disabled) { color: #b3261e; }
.hw-chip-clear { padding: 2px 8px; border: 1px solid #d5dae1; border-radius: 999px; background: #fff; color: #6b7684; font-size: 10px; cursor: pointer; }
.hw-chip-x:disabled, .hw-chip-clear:disabled { opacity: 0.5; cursor: not-allowed; }
.hw-unknown { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 1px dashed #d5dae1; border-radius: 10px; background: #fff; color: #6b7684; font-size: 11px; }
.hw-unknown strong { font-size: 13px; color: #9a5b00; }
`;

// src/client/selection-dock.tsx
var import_react7 = require("react");

// src/client/selection-store.ts
var import_react6 = require("react");
var API = "/agentic";
var EMPTY = { sessionId: null, surface: null, items: [] };
var mirror = EMPTY;
var revision = 0;
var listeners = /* @__PURE__ */ new Set();
function publish(next) {
  revision += 1;
  mirror = next;
  for (const listener of listeners) listener();
}
function useSelectionMirror() {
  return (0, import_react6.useSyncExternalStore)(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => mirror
  );
}
function applySelectionEvent(event) {
  publish({
    sessionId: typeof event?.sessionId === "string" ? event.sessionId : null,
    surface: typeof event?.surface === "string" ? event.surface : null,
    items: Array.isArray(event?.items) ? event.items.filter((item) => typeof item?.id === "string").map((item) => ({ id: item.id, label: typeof item.label === "string" ? item.label : item.id })) : []
  });
}
async function restoreSelection(sessionId) {
  const before = revision;
  const response = await fetch("/agentic-workspace/selection?sessionId=" + encodeURIComponent(sessionId));
  const body = await response.json();
  if (before !== revision) return;
  if (!response.ok || !body.ok || body.sessionId !== sessionId) throw new Error("待发引用读取失败");
  applySelectionEvent({ ...body.selection, sessionId });
}
function resetSelectionMirror() {
  publish(EMPTY);
}
async function saveSelection(ownerSessionId, surface, items) {
  if (ownerSessionId === "" || surface === "") throw new Error("事件里没有会话或面，无法提交选中");
  const before = revision;
  const response = await fetch(`${API}/selection`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", "x-agentic-protocol": String(PROTOCOL_VERSION) },
    body: JSON.stringify({ sessionId: ownerSessionId, surface, items })
  });
  const body = await response.json().catch(() => null);
  if (before !== revision) return;
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.message === "string" ? body.message : `POST /agentic/selection 返回 ${response.status}`);
  }
  publish({
    sessionId: ownerSessionId,
    surface: typeof body.surface === "string" ? body.surface : null,
    items: Array.isArray(body.items) ? body.items : []
  });
}

// src/client/selection-dock.tsx
var import_jsx_runtime7 = require("react/jsx-runtime");
function SelectionDock(props) {
  const mirror2 = useSelectionMirror();
  const [busy, setBusy] = (0, import_react7.useState)(false);
  const [note2, setNote] = (0, import_react7.useState)(null);
  const sessionId = typeof props.session?.sessionId === "string" ? props.session.sessionId : "";
  const active = mirror2.sessionId !== null && mirror2.items.length > 0 && mirror2.sessionId === sessionId;
  async function submit(items) {
    const ownerSessionId = mirror2.sessionId;
    const surface = mirror2.surface;
    if (ownerSessionId === null || surface === null) return;
    setBusy(true);
    try {
      await saveSelection(ownerSessionId, surface, items);
      setNote(null);
    } catch (error) {
      setNote(`没改成：${messageOf(error)}`);
    } finally {
      setBusy(false);
    }
  }
  if (!active) return null;
  return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "hw-dock", children: [
    /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: "hw-chips-label", children: [
      "已加入对话 · ",
      mirror2.items.length,
      " 项"
    ] }),
    mirror2.items.map((item) => /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: "hw-chip", title: item.id, children: [
      /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { children: item.label }),
      /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
        "button",
        {
          type: "button",
          className: "hw-chip-x",
          title: "移出对话",
          disabled: busy,
          onClick: () => void submit(mirror2.items.filter((other) => other.id !== item.id)),
          children: "×"
        }
      )
    ] }, item.id)),
    /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("button", { type: "button", className: "hw-chip-clear", disabled: busy, onClick: () => void submit([]), children: "清空" }),
    /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "hw-dock-note", children: note2 ?? "随下一条消息带入 · 选中是指向，不是事实" })
  ] });
}

// src/client/session.ts
var import_react8 = require("react");
var REFERENCE_SOURCE = "helloWorkspace";
function useSessionReference(ctx, sessionId, onError) {
  const [reference, setReference] = (0, import_react8.useState)(null);
  const live = (0, import_react8.useRef)(null);
  const stepping = (0, import_react8.useRef)([]);
  const drainable = (0, import_react8.useRef)([]);
  (0, import_react8.useEffect)(() => {
    const client = ctx;
    if (!client || sessionId === null) {
      const previous = live.current;
      live.current = null;
      if (previous !== null) stepping.current.push(previous);
      setReference(null);
      return;
    }
    let cancelled = false;
    const acquire = async () => {
      const sessions = client.sessions;
      if (sessions.list.getSnapshot().byId[sessionId] === void 0) {
        await sessions.refresh();
        if (cancelled) return;
      }
      const next = sessions.retain(sessionId, { source: REFERENCE_SOURCE });
      const previous = live.current;
      live.current = next;
      setReference(next);
      if (previous !== null) stepping.current.push(previous);
    };
    void acquire().catch((error) => {
      if (cancelled) return;
      onError(`会话 ${sessionId} 无法打开：${error instanceof Error ? error.message : String(error)}`);
      setReference(null);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId, ctx, onError]);
  (0, import_react8.useEffect)(() => {
    const ready = drainable.current.splice(0);
    drainable.current = stepping.current;
    stepping.current = [];
    if (ready.length === 0) return;
    setTimeout(() => {
      for (const ref of ready) releaseQuietly(ref);
    }, 0);
  });
  (0, import_react8.useEffect)(
    () => () => {
      const final = live.current;
      live.current = null;
      if (final === null) return;
      setTimeout(() => releaseQuietly(final), 0);
    },
    []
  );
  return reference?.sessionId === sessionId ? reference : null;
}
function releaseQuietly(reference) {
  try {
    reference.release();
  } catch {
  }
}

// src/client/index.tsx
var import_jsx_runtime8 = require("react/jsx-runtime");
var name = "agenticui-workspace";
var inject = ["slots", "layout", "sessions"];
var PANEL_ID = "agenticui-workspace";
var API2 = "/agentic";
var CSS_TAG = "dsh-agenticui-workspace";
var clientCtx = null;
var SHELL_STYLES = `
.hw-frame { display: flex; height: 100%; min-height: 0; background: #f7f8f9; color: #1b232c; font: 13px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
.hw-left { width: 360px; flex: 0 0 auto; display: flex; flex-direction: column; gap: 12px; padding: 16px; overflow: auto; border-right: 1px solid #e3e7ec; background: #fbfcfd; }
.hw-brand { display: flex; flex-direction: column; gap: 2px; }
.hw-tabs {display:flex;gap:4px;background:#e9eef6;padding:4px;border-radius:10px}
.hw-tabs button {flex:1;cursor:pointer;border:0;border-radius:7px;background:transparent;color:#536580;font:inherit;padding:6px}
.hw-tabs button[aria-pressed=true] {background:white;color:#204fbc;box-shadow:0 1px 4px #162b5215}
.hw-brand strong { font-size: 14px; }
.hw-brand span { font-size: 11px; color: #6b7684; }
.hw-idle { display: flex; flex-direction: column; gap: 6px; padding: 18px 16px; border: 1px dashed #e3e7ec; border-radius: 10px; background: #fff; }
.hw-idle strong { font-size: 13px; font-weight: 500; color: #6b7684; }
.hw-idle span { font-size: 11px; color: #6b7684; }
.hw-hint { margin: 0; font-size: 11px; line-height: 1.7; color: #6b7684; }
.hw-log { margin: 0; padding: 0 0 0 16px; font-size: 11px; line-height: 1.8; color: #6b7684; }
.hw-error { margin: 0; font-size: 11px; color: #b3261e; }
.hw-right { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: #fff; }
.hw-right > * { min-height: 0; }
.hw-wait { margin: auto; font-size: 12px; color: #6b7684; }
.hw-dock { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 16px 8px; padding: 8px 10px; border: 1px solid #bfe3d2; border-radius: 10px; background: #f6fbf8; font-size: 11px; }
.hw-dock-note { margin-left: auto; color: #6b7684; }
@media (max-width: 1180px) { .hw-left { width: 300px; } }
`;
function WorkspacePanel(props) {
  const [mode, setMode] = (0, import_react9.useState)("visual");
  return /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(SessionPanel, { ...props, mode, setMode }, mode);
}
function SessionPanel(props) {
  const { mode } = props;
  const [handshake, setHandshake] = (0, import_react9.useState)(null);
  const [sessionId, setSessionId] = (0, import_react9.useState)(null);
  const connection = (0, import_react9.useRef)(null);
  const [taskNav, setTasks] = (0, import_react9.useState)(null);
  const [sessionNote, setSessionNote] = (0, import_react9.useState)(null);
  const [navigation, setNavigate] = (0, import_react9.useState)(null);
  const selection = useSelectionMirror();
  const [log, setLog] = (0, import_react9.useState)([]);
  const navigate = navigation?.sessionId === sessionId ? navigation : null;
  const addLog = (0, import_react9.useCallback)((line) => {
    setLog((previous) => [line, ...previous].slice(0, 6));
  }, []);
  const noteSession = (0, import_react9.useCallback)((message) => setSessionNote(message), []);
  const reference = useSessionReference(clientCtx, sessionId, noteSession);
  (0, import_react9.useEffect)(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`${API2}/status`, { credentials: "same-origin" });
        const status = await response.json().catch(() => null);
        if (cancelled) return;
        const next = {
          ok: status?.ok === true && status.protocolVersion === PROTOCOL_VERSION,
          version: typeof status?.protocolVersion === "number" ? status.protocolVersion : null,
          namespace: typeof status?.namespace === "string" ? status.namespace : null,
          surfaces: typeof status?.surfaceCount === "number" ? status.surfaceCount : 0
        };
        setHandshake(next);
        if (!next.ok) {
          setSessionNote("无法连接工作台，请检查服务并确认两端使用协议 v4");
          return;
        }
        addLog(`握手成功：协议 v${next.version} · ${next.namespace} · ${next.surfaces} 个面`);
        const created = await createSession(mode);
        if (cancelled) return;
        setSessionId(created);
        addLog(`演示会话 ${short(created)}`);
      } catch (error) {
        if (!cancelled) setSessionNote(`工作台连接失败：${messageOf(error)}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [addLog, mode]);
  (0, import_react9.useEffect)(() => {
    if (sessionId === null) return;
    let active = true;
    setSessionNote(null);
    setTasks(null);
    setNavigate(null);
    const workspace = workspaceConnection(sessionId, {
      render: setNavigate,
      focus: setSessionId,
      tasks: setTasks,
      error: addLog
    });
    connection.current = workspace;
    const source = new EventSource(`${API2}/events?protocol=${PROTOCOL_VERSION}&sessionId=${encodeURIComponent(sessionId)}`);
    source.onopen = () => {
      if (!active) return;
      addLog("事件流已连（SSE）");
      workspace.connect(mode === "visual");
      void restoreSelection(sessionId).catch((error) => {
        if (active) addLog(messageOf(error));
      });
    };
    source.onmessage = (message) => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (!active || event?.sessionId !== sessionId) return;
      if (event.kind === "selection-changed") {
        applySelectionEvent(event);
        addLog(
          `selection-changed：${String(event.surface ?? "—")} · ${Array.isArray(event.items) ? event.items.length : 0} 项`
        );
        return;
      }
      workspace.receive(event);
      if (event?.kind !== "navigate") return;
      addLog(`收到导航 ${String(event.surface)}`);
    };
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) setSessionNote("会话不可用，请刷新工作台");
      else addLog("事件流断开，浏览器会自动重连");
    };
    return () => {
      active = false;
      workspace.close();
      source.close();
      resetSelectionMirror();
    };
  }, [addLog, sessionId, mode]);
  const Provider = props.SessionProvider;
  const renderFactory = props.renderFactorySlot;
  const sessionReady = Provider !== void 0 && renderFactory !== void 0 && reference !== null;
  const viewContext = navigate === null ? void 0 : {
    surfaceSpec: navigate.surfaceSpec ?? null,
    selected: selection.sessionId === navigate.sessionId && selection.surface === navigate.surface ? selection.items : [],
    saveSelection: (items) => saveSelection(String(navigate.sessionId ?? ""), String(navigate.surface ?? ""), items)
  };
  return /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "hw-frame", children: [
    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("section", { className: "hw-left", children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("header", { className: "hw-brand", children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("strong", { children: "Agentic Workspace" }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { children: handshake === null ? "握手…" : handshake.ok ? `协议 v${handshake.version} · ${handshake.namespace} · 已安装 ${handshake.surfaces} 个面` : "握手失败" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("nav", { className: "hw-tabs", "aria-label": "工作台会话", children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", "aria-pressed": mode === "visual", onClick: () => mode === "visual" ? void createSession("visual").then(setSessionId).catch((error) => addLog(messageOf(error))) : props.setMode("visual"), children: "A · 交互视图" }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", "aria-pressed": mode === "text", onClick: () => props.setMode("text"), children: "B · 仅文字" })
      ] }),
      mode === "visual" && taskNav && /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { style: { display: "grid", gap: 5 }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("strong", { children: [
          "待办 · ",
          taskNav.tasks.length
        ] }),
        taskNav.tasks.map((task) => /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { onClick: () => connection.current?.choose({ taskId: task.id }), children: task.title }, task.id)),
        taskNav.continuous ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { onClick: () => connection.current?.choose({ stop: true }), children: "停止连续办理" }) : taskNav.tasks.length > 0 && /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { onClick: () => connection.current?.choose({ next: true }), children: "依次办理" })
      ] }),
      navigate?.preview && /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { onClick: () => connection.current?.back(), children: "返回表单" }),
      mode === "text" ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "hw-idle", children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("strong", { children: "文字会话" }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { children: "此会话仅提供已启用的文字查询工具，结果显示在右侧对话中。" })
      ] }) : navigate === null ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "hw-idle", children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("strong", { children: "等助手把界面转过来" }),
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { children: "在右侧会话提问，工具返回的视图会显示在这里。" })
      ] }) : /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(ViewBoundary, { event: navigate, children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(MountedView, { event: navigate, context: viewContext }) }, navigate.commandId),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("p", { className: "hw-hint", children: [
        mode === "visual" && "点击「加入对话」，下一条消息会带上选中的内容。",
        sessionId && supportsStandalone(navigate) && /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("a", { href: `/hello-ui?sessionId=${encodeURIComponent(sessionId)}`, target: "_blank", rel: "noreferrer", children: "在独立页面查看当前会话" })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("ul", { className: "hw-log", children: log.map((line, index) => /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("li", { children: line }, `${index}`)) }),
      sessionNote === null ? null : /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { className: "hw-error", children: sessionNote })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("section", { className: "hw-right", children: sessionReady ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)(Provider, { session: reference, children: [
      props.renderSlot?.("agenticui.workspace.session", {}),
      renderFactory("conversation.content", { variant: "embedded", phase: "active", hero: false })
    ] }) : /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { className: "hw-wait", children: sessionNote ?? "正在准备会话…" }) })
  ] });
}
var CREATE_DELAYS = [0, 150, 300, 600, 1200, 2400];
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function createSession(mode) {
  let lastError = null;
  for (const delay of CREATE_DELAYS) {
    if (delay > 0) await sleep(delay);
    try {
      const response = await fetch("/agentic-workspace/session?mode=" + mode, { method: "POST", credentials: "same-origin" });
      const body = await response.json();
      if (!response.ok || !body.ok || !body.sessionId) throw new Error(body.message ?? "会话创建失败");
      return body.sessionId;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("session create failed");
}
var ViewBoundary = class extends import_react9.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    void acknowledge(this.props.event, "unavailable");
  }
  render() {
    return this.state.failed ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(UnknownView, { event: this.props.event }) : this.props.children;
  }
};
function MountedView({ event, context }) {
  const matched = useView(event);
  const acknowledged = (0, import_react9.useRef)(void 0);
  (0, import_react9.useEffect)(() => {
    if (!event.commandId || acknowledged.current === event.commandId) return;
    acknowledged.current = event.commandId;
    void acknowledge(event, matched ? "applied" : "unavailable");
  }, [event, matched]);
  return matched ? matched.render(event, context) : /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(UnknownView, { event });
}
async function acknowledge(event, status) {
  const { sessionId, commandId } = event;
  if (!sessionId || !commandId) return;
  try {
    await fetch(`${API2}/navigate/ack`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-agentic-protocol": String(PROTOCOL_VERSION) },
      body: JSON.stringify({ sessionId, commandId, status })
    });
  } catch {
  }
}
function apply(ctx) {
  clientCtx = ctx;
  ctx.provide("agenticUI", { registerRenderers });
  ctx.effect(() => {
    if (document.querySelector(`style[data-plugin-css="${CSS_TAG}"]`)) return () => {
    };
    const tag = document.createElement("style");
    tag.dataset.plugin = "dsh-agenticui-workspace";
    tag.dataset.pluginCss = CSS_TAG;
    tag.textContent = SHELL_STYLES + VIEW_STYLES;
    document.head.appendChild(tag);
    return () => tag.remove();
  }, "agenticui-workspace: styles");
  ctx.slots.inject(
    "main",
    () => ctx.slots.register(
      {
        name: "main",
        key: PANEL_ID,
        children: { "agenticui.workspace.session": { kind: "single", scope: "session" } }
      },
      WorkspacePanel
    )
  );
  ctx.slots.inject(
    "conversation.input.dock",
    () => ctx.slots.register(
      { name: "conversation.input.dock", id: "agenticui-selection", order: 10 },
      SelectionDock
    )
  );
  ctx.effect(() => {
    const requested = new URLSearchParams(window.location.search).get("agentic") === "1";
    if (requested) ctx.layout.selectPanel(PANEL_ID);
    return () => {
      if (requested) ctx.layout.selectPanel(null);
      resetSelectionMirror();
      clientCtx = null;
    };
  }, "agenticui-workspace: select panel");
}

    return module.exports
  }
})

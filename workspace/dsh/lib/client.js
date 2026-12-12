// 由 scripts/build-client.mjs 生成，勿手改；源码在 src/client/。
window.__ModuleLoader__.load({
	id: "dsh-agenticui-workspace",
	factory: (require) => {
		var __modules = {
		"format": function (module, exports, require) {
"use strict";
/**
 * React 集成壳的格式化小工具：与 `workspace/render/format.mjs` 同一套规则，
 * 但这里必须返回 React 能渲染的值（字符串），所以不能直接复用 DOM 侧模块。
 *
 * 规则只有一条是业务性的：数字可能是 null（停牌、接口没给），显示成「—」，不编一个值。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.numberOrNull = numberOrNull;
exports.fixed = fixed;
exports.signed = signed;
exports.trendOf = trendOf;
exports.clockOf = clockOf;
exports.short = short;
exports.readTextList = readTextList;
exports.sizeOf = sizeOf;
exports.stampOf = stampOf;
exports.messageOf = messageOf;
/** 事件里的数字一律收成有限数字或 null；界面上 null 显示「—」。 */
function numberOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function fixed(value) {
    return value === null ? '—' : value.toFixed(2);
}
function signed(value, suffix = '') {
    if (value === null)
        return '—';
    return `${value > 0 ? '+' : ''}${value.toFixed(2)}${suffix}`;
}
/** A 股习惯：红涨绿跌。返回的是样式类名。 */
function trendOf(change) {
    if (change === null || change === 0)
        return 'hw-flat';
    return change > 0 ? 'hw-up' : 'hw-down';
}
function clockOf(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('zh-CN', { hour12: false });
}
/** 会话 id 太长：只显示尾段，便于在日志里对上。 */
function short(id) {
    return id.length <= 10 ? id : `…${id.slice(-8)}`;
}
function readTextList(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw.filter((item) => typeof item === 'string' && item !== '');
}
/** 字节数 → 人类可读大小；与 DOM 侧 `sizeOf` 同一口径。 */
function sizeOf(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return '—';
    if (value >= 1024 * 1024)
        return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    if (value >= 1024)
        return `${(value / 1024).toFixed(1)} KB`;
    return `${value} B`;
}
/** ISO 时点 → 本地月-日 时:分；与 DOM 侧 `stampOf` 同一口径。 */
function stampOf(iso) {
    const date = new Date(String(iso ?? ''));
    if (Number.isNaN(date.getTime()))
        return '—';
    return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
		},
		"index": function (module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.inject = exports.name = void 0;
exports.apply = apply;
const jsx_runtime_1 = require("react/jsx-runtime");
/**
 * workspace 的 client 半面：接管 DSH 主面板，**左边 workspace，右边原生会话**。
 *
 * 与 `workspace/ui/`（独立壳）的分工：
 * - 独立壳证明「会话能打开界面」；这里再往前走一步，把 workspace 与会话放进同一页。
 * - 两边读的是同一个 `/agentic` 通道；差别只在宿主给的布局能力。
 *
 * 页面不写在这个文件里：navigate 事件的 `view` 名交给 `views.tsx` 的注册表，
 * 面板只负责「握手 → 订阅 → 查表渲染 → 回执」。加一个页面时面板不改。
 *
 * 布局来自 `ctx.layout` 与 `main` 插槽：注册一个自有 main 面板并选中它，
 * 面板内部左栏自绘 workspace，右栏把 DSH 原生会话（SessionProvider + conversation.content）
 * 嵌进来 —— 与 rmb-edl 仓库 `app/agent/dsh` 的工作台同形，只是这里是示例。
 *
 * 演示会话：DSH 不向外暴露「当前选中会话」，所以这里自己确保一条——
 * `sessionStorage` 记住 id，刷新复用；打不开就新建一条，不让右栏空着。
 *
 * 本文件只依赖平台模块表里的 react；所有 `@deepseek-ai/*` 都是 `import type`，
 * 编译期擦除，运行时不需要它们出现在模块表里。
 */
const react_1 = require("react");
const format_1 = require("./format");
const views_1 = require("./views");
const selection_dock_1 = require("./selection-dock");
const selection_store_1 = require("./selection-store");
const session_1 = require("./session");
exports.name = 'agenticui-workspace';
exports.inject = ['slots', 'layout', 'sessions'];
/** 自有主面板的身份；`ctx.layout.selectPanel` 用它把中央区换成这个面板。 */
const PANEL_ID = 'agenticui-workspace';
const API = '/agentic';
/** 演示会话 id 的暂存键：刷新复用，不让每次打开都新建一条。 */
const SESSION_KEY = 'agenticui-workspace.session';
const CSS_TAG = 'dsh-agenticui-workspace';
/** apply 期间挂上的实例，供面板取用（单页单实例）。 */
let clientCtx = null;
/** 壳的布局样式。页面自己的样式在 `views.tsx` 的 VIEW_STYLES 里，两边各管各的。 */
const SHELL_STYLES = `
.hw-frame { display: flex; height: 100%; min-height: 0; background: #f7f8f9; color: #1b232c; font: 13px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
.hw-left { width: 360px; flex: 0 0 auto; display: flex; flex-direction: column; gap: 12px; padding: 16px; overflow: auto; border-right: 1px solid #e3e7ec; background: #fbfcfd; }
.hw-brand { display: flex; flex-direction: column; gap: 2px; }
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
/**
 * 工作台面板：左 workspace、右原生会话。
 * @param props 框架注入的会话座位与工厂渲染能力
 */
function WorkspacePanel(props) {
    const [handshake, setHandshake] = (0, react_1.useState)(null);
    const [sessionId, setSessionId] = (0, react_1.useState)(null);
    const [sessionNote, setSessionNote] = (0, react_1.useState)(null);
    /** 最近一条 navigate 事件：页面由 `views.tsx` 按 view 名画，面板不认具体页面。 */
    const [navigate, setNavigate] = (0, react_1.useState)(null);
    /**
     * 会话单份选中：与 Composer 引用条同读一份壳级镜像（selection-store）。
     * 刷新后镜像清空；宿主那一份随下一条 prompt 消费后广播空事件，两边同步消失。
     */
    const selection = (0, selection_store_1.useSelectionMirror)();
    const [log, setLog] = (0, react_1.useState)([]);
    /** 演示会话失效只重试一次：避免「打不开 → 新建 → 又打不开」无限循环。 */
    const retried = (0, react_1.useRef)(false);
    const addLog = (0, react_1.useCallback)((line) => {
        setLog((previous) => [line, ...previous].slice(0, 6));
    }, []);
    const noteSession = (0, react_1.useCallback)((message) => setSessionNote(message), []);
    const reference = (0, session_1.useSessionReference)(clientCtx, sessionId, noteSession);
    // 1. 握手，并确保有一条可用的演示会话（刷新复用，失效重建）
    (0, react_1.useEffect)(() => {
        let cancelled = false;
        void (async () => {
            try {
                const response = await fetch(`${API}/status`, { credentials: 'same-origin' });
                /** @type {any} */
                const status = await response.json().catch(() => null);
                if (cancelled)
                    return;
                const next = {
                    ok: status?.ok === true,
                    version: typeof status?.protocolVersion === 'number' ? status.protocolVersion : null,
                    namespace: typeof status?.namespace === 'string' ? status.namespace : null,
                    surfaces: typeof status?.surfaceCount === 'number' ? status.surfaceCount : 0,
                    workspace: typeof status?.workspace?.path === 'string' ? status.workspace.path : null,
                };
                setHandshake(next);
                if (!next.ok) {
                    addLog('握手失败：/agentic 没挂上，或这一页没通过栅栏');
                    return;
                }
                addLog(`握手成功：协议 v${next.version} · ${next.namespace} · ${next.surfaces} 个面`);
                const stored = window.sessionStorage.getItem(SESSION_KEY);
                if (stored !== null) {
                    setSessionId(stored);
                    addLog(`复用演示会话 ${(0, format_1.short)(stored)}`);
                    return;
                }
                addLog('准备演示会话：等 host 的会话服务就绪');
                const created = await createSession(next.workspace);
                if (cancelled)
                    return;
                setSessionId(created);
                addLog(`新建演示会话 ${(0, format_1.short)(created)}`);
            }
            catch (error) {
                if (!cancelled)
                    addLog(`握手中断：${(0, format_1.messageOf)(error)}`);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [addLog]);
    // 2. 记下的会话打不开（例如 DSH 重启后 id 失效）：清掉暂存，重建一条
    (0, react_1.useEffect)(() => {
        if (sessionId === null || reference !== null || sessionNote === null || retried.current)
            return;
        retried.current = true;
        window.sessionStorage.removeItem(SESSION_KEY);
        void (async () => {
            try {
                const created = await createSession(handshake?.workspace ?? null);
                setSessionNote(null);
                setSessionId(created);
                addLog(`原会话打不开，已新建 ${(0, format_1.short)(created)}`);
            }
            catch (error) {
                setSessionNote(`新建会话失败：${(0, format_1.messageOf)(error)}`);
            }
        })();
    }, [sessionId, reference, sessionNote, handshake, addLog]);
    // 3. 订阅事件流：navigate 到了就交给 view 注册表，然后回执
    (0, react_1.useEffect)(() => {
        const source = new EventSource(`${API}/events`);
        source.onopen = () => addLog('事件流已连（SSE）');
        source.onmessage = (message) => {
            /** @type {any} */
            let event;
            try {
                event = JSON.parse(message.data);
            }
            catch {
                return;
            }
            if (event?.kind === 'selection-changed') {
                // 选中是会话级状态：POST 与 SSE 都写同一份壳级镜像，左栏与 Composer 引用条随之更新
                (0, selection_store_1.applySelectionEvent)(event);
                addLog(`selection-changed：${String(event.surface ?? '—')} · ${Array.isArray(event.items) ? event.items.length : 0} 项`);
                return;
            }
            if (event?.kind !== 'navigate')
                return;
            setNavigate(event);
            const view = typeof event.target?.view === 'string' ? event.target.view : null;
            addLog(`navigate ${String(event.surface ?? '—')} ← ${(0, format_1.short)(String(event.sessionId ?? ''))} → ${view === null ? '（没有声明 view）' : (0, views_1.viewOf)(event) === null ? `${view}（没有实现）` : `已画出 ${view}`}`);
            void acknowledge(String(event.commandId ?? ''));
        };
        source.onerror = () => addLog('事件流断开，浏览器会自动重连');
        return () => source.close();
    }, [addLog]);
    const Provider = props.SessionProvider;
    const renderFactory = props.renderFactorySlot;
    const sessionReady = Provider !== undefined && renderFactory !== undefined && reference !== null;
    const matched = navigate === null ? null : (0, views_1.viewOf)(navigate);
    /** 「界面选中」的壳侧上下文：面声明随 navigate 下发，已加入条目来自面板镜像。 */
    const viewContext = navigate === null
        ? undefined
        : {
            surfaceSpec: navigate.surfaceSpec ?? null,
            selected: selection.sessionId === navigate.sessionId && selection.surface === navigate.surface
                ? selection.items
                : [],
            saveSelection: (items) => (0, selection_store_1.saveSelection)(String(navigate.sessionId ?? ''), String(navigate.surface ?? ''), items),
        };
    return ((0, jsx_runtime_1.jsxs)("div", { className: "hw-frame", children: [(0, jsx_runtime_1.jsxs)("section", { className: "hw-left", children: [(0, jsx_runtime_1.jsxs)("header", { className: "hw-brand", children: [(0, jsx_runtime_1.jsx)("strong", { children: "Agentic Workspace" }), (0, jsx_runtime_1.jsx)("span", { children: handshake === null
                                    ? '握手…'
                                    : handshake.ok
                                        ? `协议 v${handshake.version} · ${handshake.namespace} · ${handshake.surfaces} 个面`
                                        : '握手失败' })] }), navigate === null ? ((0, jsx_runtime_1.jsxs)("div", { className: "hw-idle", children: [(0, jsx_runtime_1.jsx)("strong", { children: "\u7B49\u52A9\u624B\u628A\u754C\u9762\u8F6C\u8FC7\u6765" }), (0, jsx_runtime_1.jsx)("span", { children: "\u5728\u53F3\u4FA7\u4F1A\u8BDD\u91CC\u8BF4\u4E00\u53E5\u300C\u8DDF\u5F20\u4E09\u6253\u4E2A\u62DB\u547C\u300D\u6216\u300C\u770B\u4E0B\u6700\u65B0\u7684\u4E0A\u8BC1\u6307\u6570\u300D" })] })) : matched === null ? ((0, jsx_runtime_1.jsx)(views_1.UnknownView, { event: navigate })) : (matched.render(navigate, viewContext)), (0, jsx_runtime_1.jsx)("p", { className: "hw-hint", children: "\u5DE6\u8FB9\u662F workspace\uFF0C\u53F3\u8FB9\u662F DSH \u539F\u751F\u4F1A\u8BDD\u3002\u9875\u9762\u6765\u81EA\u63D2\u4EF6\uFF1A\u6A21\u578B\u628A\u59D3\u540D\u6216\u6807\u7684\u653E\u8FDB\u5DE5\u5177\u53C2\u6570\uFF0C host \u6309\u767B\u8BB0\u6821\u9A8C\u540E\u968F navigate \u4E8B\u4EF6\u9001\u5230\u8FD9\u91CC\uFF0C`views.tsx` \u6309 view \u540D\u67E5\u8868\u6E32\u67D3\uFF1B \u884C\u60C5\u7531\u63D2\u4EF6\u53BB\u771F\u5B9E\u63A5\u53E3\u53D6\uFF0C\u53D6\u4E0D\u5230\u5C31\u6574\u6B21\u5931\u8D25\uFF0C\u4E0D\u663E\u793A\u5047\u6570\u5B57\u3002" }), (0, jsx_runtime_1.jsx)("ul", { className: "hw-log", children: log.map((line, index) => ((0, jsx_runtime_1.jsx)("li", { children: line }, `${index}`))) }), sessionNote === null ? null : (0, jsx_runtime_1.jsx)("p", { className: "hw-error", children: sessionNote })] }), (0, jsx_runtime_1.jsx)("section", { className: "hw-right", children: sessionReady ? ((0, jsx_runtime_1.jsxs)(Provider, { session: reference, children: [props.renderSlot?.('agenticui.workspace.session', {}), renderFactory('conversation.content', { variant: 'embedded', phase: 'active', hero: false })] })) : ((0, jsx_runtime_1.jsx)("p", { className: "hw-wait", children: sessionNote ?? '正在准备会话…' })) })] }));
}
/** 新建会话的重试间隔（毫秒）：总等待约 4.6 秒，覆盖 host 服务激活窗口。 */
const CREATE_DELAYS = [0, 150, 300, 600, 1200, 2400];
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
/**
 * 确保存在一条演示会话：优先复用 sessionStorage 里的 id，没有就新建。
 *
 * host 刚启动时 `session/create` 可能还报 `service-unavailable`
 * （typert gateway 里 sessionController 尚未激活），所以这里按退避重试：
 * 首屏宁可多等一会儿，也不要直接空着右栏。
 *
 * @param workspace 会话工作目录（取自带话里的 workspace.path）；null 表示交给 host 默认
 * @returns 会话 id
 */
async function createSession(workspace) {
    const client = clientCtx;
    if (client === null)
        throw new Error('client context 还没就位');
    let lastError = null;
    for (const delay of CREATE_DELAYS) {
        if (delay > 0)
            await sleep(delay);
        try {
            const created = workspace === null ? await client.sessions.create() : await client.sessions.create({ cwd: workspace });
            window.sessionStorage.setItem(SESSION_KEY, created);
            return created;
        }
        catch (error) {
            lastError = error;
        }
    }
    throw lastError ?? new Error('session create failed');
}
/** 回执：告诉框架「这个面真的到了人眼前」。失败不影响画面，下一次打开是新指令。 */
async function acknowledge(commandId) {
    if (commandId === '')
        return;
    try {
        await fetch(`${API}/navigate/ack`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ commandId, status: 'applied' }),
        });
    }
    catch {
        // 回执失败不改变本地画面；框架侧下一次打开会生成新的 commandId
    }
}
/**
 * client 半面入口：注入样式、注册主面板并选中它。
 * @param ctx client context
 */
function apply(ctx) {
    clientCtx = ctx;
    ctx.effect(() => {
        if (document.querySelector(`style[data-plugin-css="${CSS_TAG}"]`))
            return () => { };
        const tag = document.createElement('style');
        tag.dataset.plugin = 'dsh-agenticui-workspace';
        tag.dataset.pluginCss = CSS_TAG;
        // 壳的布局与页面的视觉一起注入：加一个页面只要再提供 view + 它的样式
        tag.textContent = SHELL_STYLES + views_1.VIEW_STYLES;
        document.head.appendChild(tag);
        return () => tag.remove();
    }, 'agenticui-workspace: styles');
    ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        children: { 'agenticui.workspace.session': { kind: 'single', scope: 'session' } },
    }, WorkspacePanel));
    // Composer 上方的「已加入对话」引用条：人把界面条目加进对话后，在输入框旁就能看见与移除
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: 'agenticui-selection', order: 10 }, selection_dock_1.SelectionDock));
    // 打开页面就进这个面板：左侧 workspace 与右侧会话同屏，不先显示 DSH 默认会话页
    ctx.effect(() => {
        ctx.layout.selectPanel(PANEL_ID);
        return () => {
            ctx.layout.selectPanel(null);
            (0, selection_store_1.resetSelectionMirror)();
            clientCtx = null;
        };
    }, 'agenticui-workspace: select panel');
}
		},
		"selection-dock": function (module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SelectionDock = SelectionDock;
const jsx_runtime_1 = require("react/jsx-runtime");
/**
 * Composer 上方的「已加入对话」引用条（`conversation.input.dock`，session 作用域）。
 *
 * Add to Chat 的完整形态：人把界面条目加进对话后，在输入框旁就能看见加了什么、
 * 逐项移除或清空 —— 否则「已添加」只回显在左栏，注意力在 Composer 时容易以为
 * 没生效。与左栏同读一份镜像（selection-store），删除入口以这里为准。
 *
 * 选中是「待发附件」：只随下一条消息的 prompt 带入一次，发送后宿主消费并广播
 * `selection-changed`（空 items），引用条与左栏标记随之一起消失。
 * 只在「当前会话」有选中时渲染；别的会话、没有选中都返回 null，不占位。
 * 选中不是对话消息：条目不进消息流（见 README §7.1）。
 */
const react_1 = require("react");
const format_1 = require("./format");
const selection_store_1 = require("./selection-store");
function SelectionDock(props) {
    const mirror = (0, selection_store_1.useSelectionMirror)();
    const [busy, setBusy] = (0, react_1.useState)(false);
    const [note, setNote] = (0, react_1.useState)(null);
    const sessionId = typeof props.session?.sessionId === 'string' ? props.session.sessionId : '';
    const active = mirror.sessionId !== null && mirror.items.length > 0 && mirror.sessionId === sessionId;
    /** 一次整体提交；成功后镜像由 store 更新，chip 随之增减，失败就地提示。 */
    async function submit(items) {
        const ownerSessionId = mirror.sessionId;
        const surface = mirror.surface;
        if (ownerSessionId === null || surface === null)
            return;
        setBusy(true);
        try {
            await (0, selection_store_1.saveSelection)(ownerSessionId, surface, items);
            setNote(null);
        }
        catch (error) {
            setNote(`没改成：${(0, format_1.messageOf)(error)}`);
        }
        finally {
            setBusy(false);
        }
    }
    if (!active)
        return null;
    return ((0, jsx_runtime_1.jsxs)("div", { className: "hw-dock", children: [(0, jsx_runtime_1.jsxs)("span", { className: "hw-chips-label", children: ["\u5DF2\u52A0\u5165\u5BF9\u8BDD \u00B7 ", mirror.items.length, " \u9879"] }), mirror.items.map((item) => ((0, jsx_runtime_1.jsxs)("span", { className: "hw-chip", title: item.id, children: [(0, jsx_runtime_1.jsx)("span", { children: item.label }), (0, jsx_runtime_1.jsx)("button", { type: "button", className: "hw-chip-x", title: "\u79FB\u51FA\u5BF9\u8BDD", disabled: busy, onClick: () => void submit(mirror.items.filter((other) => other.id !== item.id)), children: "\u00D7" })] }, item.id))), (0, jsx_runtime_1.jsx)("button", { type: "button", className: "hw-chip-clear", disabled: busy, onClick: () => void submit([]), children: "\u6E05\u7A7A" }), (0, jsx_runtime_1.jsx)("span", { className: "hw-dock-note", children: note ?? '随下一条消息带入 · 选中是指向，不是事实' })] }));
}
		},
		"selection-store": function (module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.useSelectionMirror = useSelectionMirror;
exports.applySelectionEvent = applySelectionEvent;
exports.resetSelectionMirror = resetSelectionMirror;
exports.saveSelection = saveSelection;
/**
 * 会话选中的壳侧镜像：左栏 workspace 与 Composer 引用条共用一份。
 *
 * 为什么是模块级而不是 React state：两个组件注册在不同的插槽里，不在彼此的
 * React 树中，props 传不过去；而选中本身是「会话单份」的壳级状态。写入口
 * 只有四处：POST 成功、SSE `selection-changed`、宿主消费后广播的空事件
 * （随下一条消息带入一次即清除）、fiber 卸载时归零 —— 与框架侧
 * 「新选择整体覆盖旧选择」同口径。只做回显，不做恢复（刷新后镜像清空，
 * 框架那一份仍在或已被消费，两种情况界面都不补历史）。
 */
const react_1 = require("react");
/** 与 index.tsx 同源（示例壳固定前缀）；选中路由由框架注册。 */
const API = '/agentic';
const EMPTY = { sessionId: null, surface: null, items: [] };
let mirror = EMPTY;
const listeners = new Set();
function publish(next) {
    mirror = next;
    for (const listener of listeners)
        listener();
}
/** 订阅镜像：面板与引用条都用这个 hook，读到的是同一份。 */
function useSelectionMirror() {
    return (0, react_1.useSyncExternalStore)((listener) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    }, () => mirror);
}
/** 收到 SSE `selection-changed`：照单更新镜像；条目不合法就当归零。 */
function applySelectionEvent(event) {
    publish({
        sessionId: typeof event?.sessionId === 'string' ? event.sessionId : null,
        surface: typeof event?.surface === 'string' ? event.surface : null,
        items: Array.isArray(event?.items)
            ? event.items
                .filter((item) => typeof item?.id === 'string')
                .map((item) => ({ id: item.id, label: typeof item.label === 'string' ? item.label : item.id }))
            : [],
    });
}
/** client fiber 卸载时归零：重新加载后不留上一条会话的 chips。 */
function resetSelectionMirror() {
    publish(EMPTY);
}
/**
 * 「添加到对话」的唯一提交口：POST 一次整体覆盖（空数组 = 清空）。
 * 成功后写镜像；失败把错误抛回调用方，由界面就地提示（不在这里吞掉）。
 */
async function saveSelection(ownerSessionId, surface, items) {
    if (ownerSessionId === '' || surface === '')
        throw new Error('事件里没有会话或面，无法提交选中');
    const response = await fetch(`${API}/selection`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: ownerSessionId, surface, items }),
    });
    /** 响应体可能不是 JSON（栅栏 503 之类）：统一按「拿不到 ok」处理。 */
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.ok !== true) {
        throw new Error(typeof body?.message === 'string' ? body.message : `POST /agentic/selection 返回 ${response.status}`);
    }
    publish({
        sessionId: ownerSessionId,
        surface: typeof body.surface === 'string' ? body.surface : null,
        items: Array.isArray(body.items) ? body.items : [],
    });
}
		},
		"session": function (module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REFERENCE_SOURCE = void 0;
exports.useSessionReference = useSessionReference;
/**
 * 会话引用：retain / 换代 / 释放。
 *
 * 与 rmb-edl 仓库 app/agent/dsh/src/client/session.ts 同一套时序（示例复用同一份经验）：
 * - 换会话时把上一代引用先「退下来」，等新的一代提交之后的那次 effect 再释放；
 *   先 release 会让还挂在树上的旧 Provider 子树读到已释放的引用并抛错。
 * - 卸载时延迟一拍释放，避开 StrictMode 的重挂载窗口。
 */
const react_1 = require("react");
/** 本插件的引用来源；与 DSH 自带来源区分，便于排查引用泄漏。 */
exports.REFERENCE_SOURCE = 'helloWorkspace';
/**
 * 跟随会话 id 维护一个活引用。
 * @param ctx client context（apply 期间就位，之后同一对象不变，按值比较即可）
 * @param sessionId 当前要显示的会话；null 表示没有
 * @param onError 引用拿不到时的回调
 * @returns 可直接交给 `SessionProvider` 的引用
 */
function useSessionReference(ctx, sessionId, onError) {
    const [reference, setReference] = (0, react_1.useState)(null);
    const live = (0, react_1.useRef)(null);
    /** 本次提交刚退下来的引用，下一次提交后才释放。 */
    const stepping = (0, react_1.useRef)([]);
    /** 上一轮退下来、已经可以释放的引用。 */
    const drainable = (0, react_1.useRef)([]);
    (0, react_1.useEffect)(() => {
        const client = ctx;
        if (!client || sessionId === null) {
            const previous = live.current;
            live.current = null;
            if (previous !== null)
                stepping.current.push(previous);
            setReference(null);
            return;
        }
        let next;
        try {
            next = client.sessions.retain(sessionId, { source: exports.REFERENCE_SOURCE });
        }
        catch (error) {
            onError(`会话 ${sessionId} 无法打开：${error instanceof Error ? error.message : String(error)}`);
            setReference(null);
            return;
        }
        const previous = live.current;
        live.current = next;
        setReference(next);
        if (previous !== null)
            stepping.current.push(previous);
        if (client.sessions.list.getSnapshot().byId[sessionId] === undefined) {
            // host 建的会话在客户端目录里可能还没有：拉一次，让原生历史与标题跟上
            void client.sessions.refresh().catch(() => { });
        }
    }, [sessionId, ctx, onError]);
    // 每次提交后释放上一轮退下来的引用：此时它的替代者（或 null）已经渲染完成。
    (0, react_1.useEffect)(() => {
        const ready = drainable.current.splice(0);
        drainable.current = stepping.current;
        stepping.current = [];
        if (ready.length === 0)
            return;
        setTimeout(() => {
            for (const ref of ready)
                releaseQuietly(ref);
        }, 0);
    });
    // 卸载：延迟一拍，避开 StrictMode 的重挂载窗口
    (0, react_1.useEffect)(() => () => {
        const final = live.current;
        live.current = null;
        if (final === null)
            return;
        setTimeout(() => releaseQuietly(final), 0);
    }, []);
    return reference;
}
function releaseQuietly(reference) {
    try {
        reference.release();
    }
    catch {
        // 已经释放过：重复释放不是错误，也不需要惊动用户
    }
}
		},
		"views": function (module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VIEW_STYLES = exports.VIEWS = void 0;
exports.viewOf = viewOf;
exports.UnknownView = UnknownView;
const jsx_runtime_1 = require("react/jsx-runtime");
/**
 * React 侧的 view 注册表：集成壳按 navigate 事件里的 `view` 名查表，面板里不再写 `if (view === ...)`。
 *
 * 为什么不与 `plugins/hello-world/view.mjs` 共享：DOM view 返回 `Element`，React 需要 `ReactNode`，
 * 两边各一份薄实现（技术边界，见 `design/agentic-ui/` 的插件化决策）。加一个页面时：
 *
 * - 面、目标与取数在插件目录（`plugins/<plugin>/`）;
 * - 两个静态壳在 `workspace/views.mjs` 加一行；
 * - 集成壳（这里）加一条 —— 面板、会话与事件接线都不改。
 *
 * 未知 view 画兜底卡片而不是留白：少装一个插件时，人要一眼看出「这个面没有实现」。
 */
const react_1 = require("react");
const format_1 = require("./format");
/** 问候页：一个框一句话。内容全部来自事件，壳不知道「谁是张三」。 */
const helloView = {
    name: 'hello',
    render(event) {
        const params = event?.target?.params ?? {};
        return ((0, jsx_runtime_1.jsxs)("div", { className: "hw-card", children: [(0, jsx_runtime_1.jsx)("strong", { children: String(params.message ?? '（这一面没有带内容）') }), (0, jsx_runtime_1.jsxs)("span", { children: [String(event?.surface ?? '—'), " \u00B7 \u4F1A\u8BDD ", (0, format_1.short)(String(event?.sessionId ?? '')), " \u00B7", ' ', typeof params.opens === 'number' ? `第 ${params.opens} 次打开` : '—', " \u00B7 ", (0, format_1.clockOf)(new Date().toISOString())] })] }));
    },
};
/**
 * 行情页：左栏只有 360px，所以只放最要紧的四列（名称/代码、最新、涨跌、涨跌幅）；
 * 完整八列在独立壳的同一份 view 里。表里的每个字都来自事件，壳不自己取数、不自己算涨跌。
 */
const quotesView = {
    name: 'quotes',
    render(event) {
        const params = event?.target?.params ?? {};
        const quotes = readQuotes(params.quotes);
        const notes = [];
        const unresolved = (0, format_1.readTextList)(params.unresolved);
        const missing = (0, format_1.readTextList)(params.missing);
        const skipped = (0, format_1.readTextList)(params.skipped);
        if (unresolved.length > 0)
            notes.push(`没认出来的标的：${unresolved.join('、')}`);
        if (missing.length > 0)
            notes.push(`接口没给数据的代码：${missing.join('、')}`);
        if (skipped.length > 0)
            notes.push(`一次最多查 8 个，没查：${skipped.join('、')}`);
        const tradedAt = quotes.length > 0 ? quotes.at(0)?.tradedAt ?? null : null;
        return ((0, jsx_runtime_1.jsxs)("div", { className: "hw-quotes", children: [(0, jsx_runtime_1.jsxs)("div", { className: "hw-quotes-head", children: [(0, jsx_runtime_1.jsx)("strong", { children: params.defaulted === true ? '行情快照 · 默认看板' : '行情快照' }), (0, jsx_runtime_1.jsxs)("span", { children: [String(params.source ?? '来源未知'), " \u00B7 \u884C\u60C5\u65F6\u70B9 ", tradedAt ?? '—', " \u00B7 \u8BFB\u53D6\u4E8E ", (0, format_1.clockOf)(String(params.asOf ?? ''))] })] }), (0, jsx_runtime_1.jsxs)("table", { children: [(0, jsx_runtime_1.jsx)("thead", { children: (0, jsx_runtime_1.jsxs)("tr", { children: [(0, jsx_runtime_1.jsx)("th", { children: "\u540D\u79F0 / \u4EE3\u7801" }), (0, jsx_runtime_1.jsx)("th", { children: "\u6700\u65B0" }), (0, jsx_runtime_1.jsx)("th", { children: "\u6DA8\u8DCC" }), (0, jsx_runtime_1.jsx)("th", { children: "\u6DA8\u8DCC\u5E45" })] }) }), (0, jsx_runtime_1.jsx)("tbody", { children: quotes.map((quote) => ((0, jsx_runtime_1.jsxs)("tr", { children: [(0, jsx_runtime_1.jsxs)("td", { children: [(0, jsx_runtime_1.jsx)("span", { className: "hw-name", children: quote.name }), (0, jsx_runtime_1.jsx)("span", { className: "hw-code", children: quote.symbol })] }), (0, jsx_runtime_1.jsx)("td", { className: (0, format_1.trendOf)(quote.change), children: (0, format_1.fixed)(quote.price) }), (0, jsx_runtime_1.jsx)("td", { className: (0, format_1.trendOf)(quote.change), children: (0, format_1.signed)(quote.change) }), (0, jsx_runtime_1.jsx)("td", { className: (0, format_1.trendOf)(quote.change), children: (0, format_1.signed)(quote.changePct, '%') })] }, quote.symbol))) })] }), notes.length === 0 ? null : (0, jsx_runtime_1.jsx)("p", { className: "hw-note", children: notes.join('；') }), (0, jsx_runtime_1.jsxs)("span", { children: [String(event?.surface ?? '—'), " \u00B7 \u4F1A\u8BDD ", (0, format_1.short)(String(event?.sessionId ?? '')), " \u00B7", ' ', (0, format_1.clockOf)(new Date().toISOString())] })] }));
    },
};
/**
 * 文件浏览页：左栏窄，只放三列（名称、大小、修改时间）；目录带尾斜杠。
 * 清单、排序与过滤全由插件给出，这里只负责画。
 *
 * 「添加到对话」照 IDE 的 Add to Chat：先勾选（组件内状态，不发请求），再按按钮
 * 交给壳 POST `/agentic/selection`；已加入的条目在 Composer 上方的引用条
 * （`selection-dock.tsx`）里查看与移除，左栏只留行标记。
 * 选中是待发附件：只随下一条消息带入一次（框架的「界面选中」prompt 段），
 * 发送后即消费 —— 视图只调 `ctx.saveSelection`。
 */
function FilesCard(props) {
    const { event, ctx } = props;
    const params = event?.target?.params ?? {};
    const entries = readEntries(params.entries);
    const ext = (0, format_1.readTextList)(params.ext);
    const dirLabel = String(params.path ?? '.');
    const rootPath = typeof params.rootPath === 'string' ? params.rootPath : '';
    const spec = ctx?.surfaceSpec?.selection ?? null;
    const max = typeof spec?.max === 'number' ? spec.max : 20;
    const selectable = spec !== null && ctx?.saveSelection !== undefined;
    const joined = ctx?.selected ?? [];
    /** 文件相对路径 → 提交给框架的定位 id（模型据此读文件，不靠猜）。 */
    const idOf = (rel) => (rootPath === '' ? rel : `${rootPath.replace(/\/+$/, '')}/${rel}`);
    const joinedIds = (0, react_1.useMemo)(() => new Set(joined.map((item) => item.id)), [joined]);
    const [picked, setPicked] = (0, react_1.useState)([]);
    const [busy, setBusy] = (0, react_1.useState)(false);
    const [note, setNote] = (0, react_1.useState)(null);
    const parts = [`${entries.length} 项`];
    if (params.truncated === true)
        parts.push(`共 ${String(params.total ?? '?')} 项，只显示前 ${entries.length} 项`);
    if (ext.length > 0)
        parts.push(`只看 .${ext.join(' / .')}`);
    /** 一次整体提交；成功后由壳更新 `ctx.selected`，本地勾选清空，失败就地提示。 */
    async function submit(items) {
        const save = ctx?.saveSelection;
        if (save === undefined)
            return;
        setBusy(true);
        try {
            await save(items);
            setPicked([]);
            setNote(null);
        }
        catch (error) {
            setNote(`没加上：${(0, format_1.messageOf)(error)}`);
        }
        finally {
            setBusy(false);
        }
    }
    function toggle(rel, checked) {
        if (checked) {
            if (picked.length >= max) {
                setNote(`一次最多 ${max} 项，先移除几个再加`);
                return;
            }
            setPicked((previous) => [...previous, rel]);
        }
        else {
            setPicked((previous) => previous.filter((item) => item !== rel));
        }
    }
    function addPicked() {
        if (picked.length === 0)
            return;
        const merged = [...joined];
        for (const rel of picked) {
            const id = idOf(rel);
            if (!merged.some((item) => item.id === id))
                merged.push({ id, label: rel });
        }
        if (merged.length > max) {
            setNote(`一次最多 ${max} 项，先移除几个再加`);
            return;
        }
        void submit(merged);
    }
    return ((0, jsx_runtime_1.jsxs)("div", { className: "hw-files", children: [(0, jsx_runtime_1.jsxs)("div", { className: "hw-files-head", children: [(0, jsx_runtime_1.jsx)("strong", { children: dirLabel === '.' ? './' : `${dirLabel}/` }), (0, jsx_runtime_1.jsx)("span", { children: parts.join(' · ') })] }), entries.length === 0 ? ((0, jsx_runtime_1.jsx)("p", { className: "hw-note", children: "\u8FD9\u4E2A\u76EE\u5F55\u4E0B\u6CA1\u6709\u5339\u914D\u7684\u6761\u76EE" })) : ((0, jsx_runtime_1.jsxs)("table", { children: [(0, jsx_runtime_1.jsx)("thead", { children: (0, jsx_runtime_1.jsxs)("tr", { children: [selectable ? (0, jsx_runtime_1.jsx)("th", {}) : null, (0, jsx_runtime_1.jsx)("th", { children: "\u540D\u79F0" }), (0, jsx_runtime_1.jsx)("th", { children: "\u5927\u5C0F" }), (0, jsx_runtime_1.jsx)("th", { children: "\u4FEE\u6539\u65F6\u95F4" })] }) }), (0, jsx_runtime_1.jsx)("tbody", { children: entries.map((entry) => ((0, jsx_runtime_1.jsxs)("tr", { className: joinedIds.has(idOf(entry.rel)) ? 'hw-in-chat' : undefined, children: [selectable ? ((0, jsx_runtime_1.jsx)("td", { className: "hw-pick-cell", children: entry.kind === 'file' && entry.rel !== '' ? ((0, jsx_runtime_1.jsx)("input", { type: "checkbox", className: "hw-pick", checked: picked.includes(entry.rel), onChange: (change) => toggle(entry.rel, change.currentTarget.checked), title: `把 ${entry.rel} 添加到对话` })) : null })) : null, (0, jsx_runtime_1.jsx)("td", { className: entry.kind === 'dir' ? 'hw-dir' : undefined, children: entry.kind === 'dir' ? `${entry.name}/` : entry.name }), (0, jsx_runtime_1.jsx)("td", { className: "hw-dim", children: entry.kind === 'dir' ? '—' : (0, format_1.sizeOf)(entry.size) }), (0, jsx_runtime_1.jsx)("td", { className: "hw-dim", children: entry.kind === 'dir' ? '—' : (0, format_1.stampOf)(entry.modifiedAt) })] }, `${entry.kind}:${entry.rel}`))) })] })), selectable ? ((0, jsx_runtime_1.jsxs)("div", { className: "hw-actions", children: [(0, jsx_runtime_1.jsx)("button", { type: "button", className: "hw-add", disabled: busy || picked.length === 0, onClick: addPicked, children: picked.length === 0 ? '添加到对话' : `添加到对话（${picked.length}）` }), joined.length === 0 ? null : (0, jsx_runtime_1.jsxs)("span", { className: "hw-dim", children: ["\u5DF2\u52A0\u5165 ", joined.length, " \u9879 \u00B7 \u5728\u8F93\u5165\u6846\u4E0A\u65B9\u67E5\u770B/\u79FB\u9664"] })] })) : null, note === null ? null : (0, jsx_runtime_1.jsx)("p", { className: "hw-note", children: note }), (0, jsx_runtime_1.jsxs)("span", { children: [String(event?.surface ?? '—'), " \u00B7 \u4F1A\u8BDD ", (0, format_1.short)(String(event?.sessionId ?? '')), " \u00B7", ' ', (0, format_1.clockOf)(new Date().toISOString())] })] }));
}
const filesView = {
    name: 'files',
    render(event, ctx) {
        return (0, jsx_runtime_1.jsx)(FilesCard, { event: event, ctx: ctx });
    },
};
/** ↓ 加一个页面：加一条 */
exports.VIEWS = [helloView, quotesView, filesView];
/** 按事件里的 view 名取渲染函数；未知返回 null，由面板画兜底。 */
function viewOf(event) {
    const name = typeof event?.target?.view === 'string' ? event.target.view : '';
    return exports.VIEWS.find((view) => view.name === name) ?? null;
}
/** 未知 view 的兜底：说清是哪个面、哪个 view，人要能分辨「没装插件」与「插件出错」。 */
function UnknownView(props) {
    return ((0, jsx_runtime_1.jsxs)("div", { className: "hw-unknown", children: [(0, jsx_runtime_1.jsx)("strong", { children: "\u8FD9\u4E2A\u9762\u6CA1\u6709\u5BF9\u5E94\u7684\u89C6\u56FE\u5B9E\u73B0" }), (0, jsx_runtime_1.jsxs)("span", { children: ["\u9762 ", String(props.event?.surface ?? '—'), " \u00B7 view ", String(props.event?.target?.view ?? '—')] }), (0, jsx_runtime_1.jsxs)("span", { children: ["\u4F1A\u8BDD ", (0, format_1.short)(String(props.event?.sessionId ?? ''))] })] }));
}
/** 事件里的 entries → 界面用的行；不认识的一律按文件、值收成 null。`rel` 是「添加到对话」的键。 */
function readEntries(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw.map((item) => ({
        name: String(item?.name ?? '—'),
        kind: item?.kind === 'dir' ? 'dir' : 'file',
        rel: typeof item?.rel === 'string' ? item.rel : '',
        size: (0, format_1.numberOrNull)(item?.size),
        modifiedAt: typeof item?.modifiedAt === 'string' ? item.modifiedAt : null,
    }));
}
/** 事件里的 quotes → 界面用的行；任何不是有限数字的字段都收成 null。 */
function readQuotes(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw.map((item) => ({
        symbol: String(item?.symbol ?? ''),
        name: String(item?.name ?? '—'),
        price: (0, format_1.numberOrNull)(item?.price),
        change: (0, format_1.numberOrNull)(item?.change),
        changePct: (0, format_1.numberOrNull)(item?.changePct),
        tradedAt: typeof item?.tradedAt === 'string' ? item.tradedAt : null,
    }));
}
/**
 * 页面样式：与 `workspace/render/views.mjs` 的 VIEW_STYLES 同一套视觉，
 * 但类名带 `hw-` 前缀（集成壳左栏），注入与否都只影响自己的面板。
 */
exports.VIEW_STYLES = `
.hw-card { display: flex; flex-direction: column; gap: 6px; padding: 18px 16px; border: 1px solid #bfe3d2; border-radius: 10px; background: #fafdfb; }
.hw-card strong { font-size: 22px; line-height: 1.3; letter-spacing: -0.5px; }
.hw-card span { font-size: 11px; color: #6b7684; }
.hw-quotes { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid #bfe3d2; border-radius: 10px; background: #fafdfb; }
.hw-quotes-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 11px; color: #6b7684; }
.hw-quotes-head strong { font-size: 13px; color: #1b232c; }
.hw-quotes table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.hw-quotes th, .hw-quotes td { padding: 6px 6px; text-align: right; white-space: nowrap; border-bottom: 1px solid #edf0f3; }
.hw-quotes th { font-size: 10px; font-weight: 500; color: #6b7684; }
.hw-quotes th:first-child, .hw-quotes td:first-child { text-align: left; }
.hw-quotes tbody tr:last-child td { border-bottom: none; }
.hw-quotes .hw-name { font-weight: 600; color: #111827; }
.hw-quotes .hw-code { margin-left: 5px; font-size: 10px; color: #6b7684; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
/* A 股习惯：红涨绿跌 */
.hw-up { color: #c0392b; }
.hw-down { color: #0f7b4f; }
.hw-flat { color: #6b7684; }
.hw-note { margin: 0; font-size: 11px; color: #9a5b00; }
.hw-files { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid #bfe3d2; border-radius: 10px; background: #fafdfb; }
.hw-files-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 11px; color: #6b7684; }
.hw-files-head strong { font-size: 13px; color: #1b232c; }
.hw-files table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.hw-files th, .hw-files td { padding: 6px 6px; text-align: right; white-space: nowrap; border-bottom: 1px solid #edf0f3; }
.hw-files th { font-size: 10px; font-weight: 500; color: #6b7684; }
.hw-files th:first-child, .hw-files td:first-child { text-align: left; }
.hw-files tbody tr:last-child td { border-bottom: none; }
.hw-files .hw-dir { font-weight: 600; color: #111827; }
.hw-files .hw-dim { font-size: 11px; color: #6b7684; }
.hw-files > span { font-size: 11px; color: #6b7684; }
/* 界面选中：勾选列、已加入标记、操作区、Composer 引用条 —— 与独立壳同一套 chip 视觉 */
.hw-files .hw-pick-cell { width: 20px; padding-right: 0; }
.hw-files .hw-pick { margin: 0; cursor: pointer; accent-color: #0f7b4f; }
.hw-files tr.hw-in-chat td { background: #f0f9f4; }
.hw-actions { display: flex; align-items: center; gap: 8px; }
.hw-add { padding: 5px 12px; border: 1px solid #0f7b4f; border-radius: 7px; background: #0f7b4f; color: #fff; font-size: 12px; cursor: pointer; }
.hw-add:hover:not(:disabled) { background: #0c6843; }
.hw-add:disabled { border-color: #d5dae1; background: #edf0f3; color: #9aa4b0; cursor: not-allowed; }
.hw-chips-label { font-size: 10px; color: #6b7684; }
.hw-chip { display: inline-flex; align-items: center; gap: 2px; padding: 2px 4px 2px 8px; border: 1px solid #bfe3d2; border-radius: 999px; background: #f0f9f4; font-size: 11px; }
.hw-chip-x { padding: 0 4px; border: none; background: none; color: #6b7684; font-size: 12px; line-height: 1; cursor: pointer; }
.hw-chip-x:hover:not(:disabled) { color: #b3261e; }
.hw-chip-clear { padding: 2px 8px; border: 1px solid #d5dae1; border-radius: 999px; background: #fff; color: #6b7684; font-size: 10px; cursor: pointer; }
.hw-chip-x:disabled, .hw-chip-clear:disabled { opacity: 0.5; cursor: not-allowed; }
.hw-unknown { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 1px dashed #d5dae1; border-radius: 10px; background: #fff; color: #6b7684; font-size: 11px; }
.hw-unknown strong { font-size: 13px; color: #9a5b00; }
`;
		},
		};
		var __cache = {};
		function __require(id) {
			var key = id.replace(/^\.\//, "").replace(/\.js$/, "");
			if (!Object.prototype.hasOwnProperty.call(__modules, key)) return require(id);
			if (!Object.prototype.hasOwnProperty.call(__cache, key)) {
				var module = { exports: {} };
				__cache[key] = module;
				__modules[key](module, module.exports, __require);
			}
			return __cache[key].exports;
		}
		__require("index");
		return __cache["index"].exports;
	}
});

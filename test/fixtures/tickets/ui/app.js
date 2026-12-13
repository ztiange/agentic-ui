// 样例域的 UI 壳：只做契约规定的五件事 —— 消费事件、渲染提案、应用导航并回执、
// 展示确认摘要、把落锤按钮交到人手里。它不产生业务写：所有写都走 /agentic/confirm 的两次调用。
//
// 没有前端框架、没有构建步骤：直接由 run.ts 以静态文件托管。
// 任务清单、界面登记、草稿字段全部从 HTTP 读，不在前端写第二套形状。

const API = '/agentic'
const VERSION = 3
let generation = 0
let stream = null
// 调试用端点：只存在于样例域，不在框架契约里（真实宿主不提供）
const DEV = '/dev'

/** @type {{ status: any, surfaces: any[], tasks: any[], sessionId: string|null, taskId: string|null, detail: any, current: any, proposals: Map<string, any>, form: Record<string, any>, pending: any }} */
const state = {
  status: null,
  surfaces: [],
  tasks: [],
  sessionId: null,
  taskId: null,
  detail: null,
  current: null,
  proposals: new Map(),
  form: {},
  pending: null,
}

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id))

// ───────────── HTTP ─────────────

async function send(url, init = {}) {
  const response = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      'x-agentic-protocol': String(VERSION),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await response.text()
  let body = null
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      body = { raw: text }
    }
  }
  return { status: response.status, body }
}

async function api(path, init = {}) {
  return send(API + path, init)
}

/** 模拟模型调工具：只在样例域存在，真实宿主由模型直接调工具触发事件 */
async function callTool(body) {
  return send(DEV + '/tool', { method: 'POST', body })
}

// ───────────── 启动 ─────────────

async function boot() {
  wire()
  await loadStatus()
  if (state.status) await loadTasks()
}

async function loadStatus() {
  const { body } = await api('/status')
  if (!body?.ok || body.protocolVersion !== VERSION) {
    toast('握手失败，需要协议 v3：' + JSON.stringify(body), 'err')
    return
  }
  state.status = body
  const protocol = $('pill-protocol')
  protocol.textContent = `协议 v${body.protocolVersion}`
  protocol.className = 'pill ok'
  const ready = $('pill-ready')
  ready.textContent = body.ready ? '就绪' : `未就绪：${body.error?.code ?? ''}`
  ready.className = body.ready ? 'pill ok' : 'pill err'
  $('pill-identity').textContent = body.identity === null
    ? '身份未知'
    : `${body.identity.displayName ?? ''}（${body.identity.accountId}）`
}

async function loadSurfaces() {
  const active = generation
  const { body } = await api('/surfaces?sessionId=' + encodeURIComponent(state.sessionId))
  if (active !== generation) return
  state.surfaces = body?.surfaces ?? []
  renderSurfaces()
  const select = /** @type {HTMLSelectElement} */ ($('dev-surface'))
  select.replaceChildren(
    ...state.surfaces.map((surface) => {
      const option = document.createElement('option')
      option.value = surface.id
      option.textContent = `${surface.title}（${surface.id}）`
      return option
    }),
  )
  suggestDraft()
}

async function loadTasks() {
  const active = generation
  const { body } = await api('/tasks')
  if (active !== generation) return
  state.tasks = body?.items ?? []
  renderTasks()
}

async function loadDetail() {
  if (state.taskId === null) return
  const active = generation
  const { body } = await api(`/tasks/${encodeURIComponent(state.taskId)}`)
  if (active === generation && body?.ok) state.detail = body.detail
}

async function selectTask(taskId) {
  const active = ++generation
  stream?.close()
  stream = null
  state.sessionId = state.taskId = state.detail = state.current = state.pending = null
  state.proposals.clear()
  state.form = {}
  state.surfaces = []
  $('events').replaceChildren()
  $('panel-body').replaceChildren()
  $('toast').hidden = true
  $('pill-session').textContent = '正在切换会话'
  $('dev-error').hidden = true
  $('dev-surface').replaceChildren()
  $('dev-draft').value = $('dev-params').value = '{}'
  renderSurfaces()
  renderPanel()
  const { status, body } = await api('/select', { method: 'POST', body: { taskId } })
  if (active !== generation) return
  if (status !== 200 || !body?.ok) {
    $('pill-session').textContent = '未选中任务'
    toast(`${body?.code ?? status}：${body?.message ?? '选中任务失败'}`, 'err')
    return
  }
  state.sessionId = body.sessionId
  state.taskId = taskId
  state.detail = body.detail
  await loadSurfaces()
  if (active !== generation) return
  connectEvents(body.sessionId)
  $('pill-session').textContent = `会话 ${body.sessionId}`
  $('pill-session').className = 'pill ok'
  renderTasks()
  renderPanel()
  toast(`已绑定任务 ${taskId}（会话 ${body.sessionId}${body.created ? '，新建' : '，复用'}）`, 'ok')
}

// ───────────── 事件 ─────────────

function connectEvents(sessionId) {
  const source = new EventSource(`${API}/events?protocol=${VERSION}&sessionId=${encodeURIComponent(sessionId)}`)
  stream = source
  source.onopen = () => {
    if (source !== stream) return
    const pill = $('pill-ready')
    pill.textContent = state.status?.ready === false ? `未就绪：${state.status?.error?.code ?? ''}` : '就绪 · 事件流已连'
    pill.className = state.status?.ready === false ? 'pill err' : 'pill ok'
  }
  source.onmessage = (message) => {
    let event
    try {
      event = JSON.parse(message.data)
    } catch {
      return
    }
    if (source !== stream || event?.sessionId !== state.sessionId) return
    logEvent(event)
    if (event.kind === 'navigate') onNavigate(event)
    if (event.kind === 'proposal') onProposal(event)
    if (event.kind === 'proposal-settled') onProposalSettled(event)
    if (event.kind === 'task-changed') onTaskChanged(event)
  }
  source.onerror = () => {
    if (source !== stream) return
    const pill = $('pill-ready')
    pill.textContent = '事件流断开'
    pill.className = 'pill err'
  }
}

function onNavigate(event) {
  const surface = state.surfaces.find((item) => item.id === event.surface)
  if (surface === undefined) {
    void ack(event.commandId, 'unavailable')
    return
  }
  state.current = { surfaceId: surface.id, target: event.target, commandId: event.commandId }
  state.pending = null
  state.form = {}
  // 已经收到过这份面的草稿就不重复覆盖：由人点「采用」再填
  try {
    renderPanel()
    void ack(event.commandId, 'applied')
  } catch {
    state.current = null
    void ack(event.commandId, 'unavailable')
    toast('面板渲染失败', 'err')
  }
}

function onProposal(event) {
  state.proposals.clear()
  state.proposals.set(event.surface, { proposalId: event.proposalId, payload: event.payload })
  renderSurfaces()
  renderPanel()
}

function onProposalSettled(event) {
  // 结算事件只带 proposalId（面由发起方知道自己按的哪一个）：按 id 反查待定提案
  if (event.outcome === 'dismissed') {
    for (const [surfaceId, proposal] of state.proposals) {
      if (proposal.proposalId === event.proposalId) state.proposals.delete(surfaceId)
    }
  }
  renderSurfaces()
  renderPanel()
}

function onTaskChanged(event) {
  void (async () => {
    const active = generation
    if (event.taskId === state.taskId) {
      // 当前任务变了：先把详情刷新到最新，再刷清单（清单的置顶行取自详情）
      await loadDetail()
      if (active !== generation) return
      state.pending = null
      renderPanel()
    }
    await loadTasks()
  })()
}

async function ack(commandId, status) {
  const active = generation
  const { body } = await api('/navigate/ack', { method: 'POST', body: { sessionId: state.sessionId, commandId, status } })
  if (active !== generation) return
  if (body?.ok !== true) logEvent({ kind: 'ack-failed', detail: body })
}

function logEvent(event) {
  const list = $('events')
  const kind = String(event.kind ?? 'event')
  const known = ['navigate', 'proposal', 'proposal-settled', 'task-changed']
  const rest = { ...event }
  delete rest.kind
  delete rest.at
  const item = el('li', {}, [
    el('span', { class: `kind ${known.includes(kind) ? kind : 'other'}`, text: kind }),
    el('span', { class: 'detail', text: summarizeEvent(rest) }),
  ])
  list.prepend(item)
  while (list.children.length > 200) list.lastElementChild?.remove()
}

function summarizeEvent(event) {
  if (event.detail !== undefined) return JSON.stringify(event.detail)
  const parts = []
  if (event.sessionId !== undefined) parts.push(`session=${event.sessionId}`)
  if (event.surface !== undefined) parts.push(`surface=${event.surface}`)
  if (event.proposalId !== undefined) parts.push(`proposal=${event.proposalId}`)
  if (event.commandId !== undefined) parts.push(`cmd=${event.commandId}`)
  if (event.outcome !== undefined) parts.push(`outcome=${event.outcome}`)
  if (event.action !== undefined) parts.push(`action=${event.action}`)
  if (event.taskId !== undefined) parts.push(`task=${event.taskId}`)
  if (event.payload !== undefined) parts.push(`payload=${JSON.stringify(event.payload)}`)
  if (event.target !== undefined) parts.push(`target=${JSON.stringify(event.target)}`)
  return parts.join('  ')
}

// ───────────── 左栏 ─────────────

function renderTasks() {
  const list = $('tasks')
  const rows = state.tasks.map((task) => taskRow(task, true))
  // 当前任务办结后会从开放清单里消失：按详情里的最新状态固定在最上面，
  // 让人看到「刚落锤的那条」去哪了，而不是以为它凭空没了
  const pinned = state.taskId !== null && !state.tasks.some((task) => task.id === state.taskId) ? state.detail?.task : null
  if (pinned !== null && pinned !== undefined) rows.unshift(taskRow(pinned, false))
  list.replaceChildren(...rows)
  if (rows.length === 0) list.append(el('li', { class: 'muted small', text: '没有开放的任务' }))
}

/**
 * @param {any} task
 * @param {boolean} clickable
 */
function taskRow(task, clickable) {
  const active = task.id === state.taskId
  return el('li', {
    class: `item${clickable ? ' clickable' : ''}${active ? ' active' : ''}`,
    onclick: clickable ? () => void selectTask(task.id) : null,
  }, [
    el('div', { class: 'title' }, [
      document.createTextNode(task.title ?? task.id),
      el('span', { class: `tag${clickable ? '' : ' done'}`, text: task.status ?? '—' }),
    ]),
    el('div', {
      class: 'meta',
      text: `${task.id} · 对象 ${task.target?.type ?? '—'} ${task.target?.id ?? '—'}${clickable ? '' : ' · 已不在开放清单'}`,
    }),
  ])
}

function renderSurfaces() {
  const list = $('surfaces')
  list.replaceChildren(
    ...state.surfaces.map((surface) => {
      const proposal = state.proposals.get(surface.id)
      const title = el('div', { class: 'title' }, [
        document.createTextNode(surface.title),
        el('span', { class: 'tag', text: surface.scope }),
        ...(proposal ? [el('span', { class: 'tag proposal', text: '有草稿待采用' })] : []),
      ])
      const meta = el('div', { class: 'meta', text: `${toolNameOf(surface)}  ${surface.draft === null ? '只导航' : '可带草稿'}` })
      const row = el('div', { class: 'row' })
      const paramNodes = []
      for (const param of surface.params ?? []) {
        // 参数按登记的类型给控件：integer 给 number 并转成数字，
        // 否则字符串会被派生的清洗当作非法项丢掉（params 走 partial 语义）
        const input =
          param.type === 'boolean'
            ? el('input', { type: 'checkbox', dataset: { param: param.name, surface: surface.id } })
            : el('input', {
                type: param.type === 'integer' ? 'number' : 'text',
                placeholder: `${param.name}：${param.description}${param.required === true ? '（必填）' : ''}`,
                dataset: { param: param.name, surface: surface.id },
                style: 'margin-bottom:6px',
              })
        paramNodes.push(input)
        row.append(input)
      }
      row.append(
        el('button', {
          class: 'btn ghost-btn',
          text: '打开',
          onclick: () => {
            /** @type {Record<string, any>} */
            const params = {}
            for (const node of paramNodes) {
              if (node.type === 'checkbox') {
                if (node.checked) params[node.dataset.param] = true
                continue
              }
              const value = node.value.trim()
              if (value === '') continue
              params[node.dataset.param] = node.type === 'number' ? Number(value) : value
            }
            void openSurface(surface, params)
          },
        }),
      )
      return el('li', { class: 'item' }, [title, meta, row])
    }),
  )
}

// ───────────── 中栏 ─────────────

function renderPanel() {
  const body = $('panel-body')
  const empty = $('panel-empty')
  const current = state.current
  const surface = current === null ? undefined : state.surfaces.find((item) => item.id === current.surfaceId)
  if (surface === undefined) {
    body.hidden = true
    empty.hidden = false
    return
  }
  empty.hidden = true
  body.hidden = false

  const nodes = []
  nodes.push(
    el('div', { class: 'panel-head' }, [
      el('div', {}, [
        el('h1', { text: surface.title }),
        el('div', {
          class: 'meta',
          text: `${surface.id} · ${surface.kind} · ${surface.scope} ｜ 工具 ${toolNameOf(surface)} ｜ commandId ${current.commandId}`,
        }),
        el('div', { class: 'meta', text: `目标：${JSON.stringify(current.target)}` }),
      ]),
      el('span', { class: 'tag', text: surface.draft === null ? '只导航，不收草稿' : '草稿只进本面板' }),
    ]),
  )
  nodes.push(el('div', { class: 'lands', text: `落锤由你按：${surface.lands}` }))

  const proposal = state.proposals.get(surface.id)
  if (proposal !== undefined) {
    nodes.push(
      el('div', { class: 'confirm-card' }, [
        el('h3', { text: '助手推来一份草稿（尚未采用）' }),
        el('pre', { class: 'meta', text: JSON.stringify(proposal.payload, null, 2) }),
        el('div', { class: 'hint', text: '提案不是写入：采用才会填进下面的字段，且仍要你自己落锤。' }),
        el('div', { class: 'row' }, [
          el('button', {
            class: 'btn',
            text: '采用并填入',
            onclick: () => void settleProposal(surface, proposal, 'accepted'),
          }),
          el('button', {
            class: 'btn ghost-btn',
            text: '忽略',
            onclick: () => void settleProposal(surface, proposal, 'dismissed'),
          }),
        ]),
      ]),
    )
  }

  if (surface.draft === null) {
    nodes.push(el('p', { class: 'muted small', text: '这个面只导航：没有可填的字段，也没有落锤动作。' }))
  } else {
    nodes.push(el('h2', { text: '草稿字段（按登记派生）', style: 'margin:6px 0 0;font-size:12px;color:#6b7684;letter-spacing:.6px;text-transform:uppercase' }))
    nodes.push(renderForm(surface))
    nodes.push(el('div', { class: 'form-error', id: 'form-error', hidden: 'hidden' }))
  }

  // 事实与落锤动作都属于「当前选中的任务」。对象面、页面面只是导航：
  // 它们的读取口按契约归领域读工具，框架不为它们另开端点，所以这里不借用任务详情冒充。
  const onCurrentTask = current.target?.kind === 'task' && current.target.taskId === state.taskId
  if (onCurrentTask && state.detail !== null && state.detail !== undefined) {
    nodes.push(renderFacts(state.detail))
    nodes.push(renderActions(surface))
  } else {
    nodes.push(
      el('p', {
        class: 'muted small',
        text: `这个面指向 ${describeTarget(current.target)}，不是当前选中的任务：事实与落锤动作只在任务面给出。`,
      }),
    )
  }

  if (state.pending !== null) nodes.push(renderConfirmation())

  body.replaceChildren(...nodes)

  // 确认摘要在字段区下面：渲染后滚过去，免得被挡住而以为「按钮按了没反应」
  if (state.pending !== null) body.querySelector('.confirm-final')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

function describeTarget(target) {
  if (target?.kind === 'object') return `${target.objectType} ${target.objectId}（${target.view}）`
  if (target?.kind === 'page') return `页面 ${target.view}${target.params ? ` ${JSON.stringify(target.params)}` : ''}`
  return JSON.stringify(target)
}

function renderForm(surface) {
  const grid = el('div', { class: 'form-grid' })
  for (const field of surface.draft.fields) {
    const value = state.form[field.name]
    /** @type {HTMLElement} */
    let control
    if (Array.isArray(field.enum)) {
      control = el('select', { dataset: { field: field.name } }, [
        el('option', { value: '', text: '（不填）' }),
        ...field.enum.map((option) => el('option', { value: String(option), text: String(option) })),
      ])
      if (value !== undefined) control.value = String(value)
    } else if (field.type === 'boolean') {
      control = el('input', { type: 'checkbox', dataset: { field: field.name } })
      control.checked = value === true
    } else if (field.type === 'integer') {
      control = el('input', { type: 'number', dataset: { field: field.name } })
      if (value !== undefined) control.value = String(value)
    } else if (field.type === 'array' || field.type === 'object') {
      control = el('textarea', {
        rows: '3',
        spellcheck: 'false',
        dataset: { field: field.name },
        placeholder: 'JSON',
      })
      control.value = value === undefined ? '' : JSON.stringify(value)
    } else {
      control = el('input', { type: 'text', dataset: { field: field.name } })
      if (field.maxLength !== undefined) control.setAttribute('maxlength', String(field.maxLength))
      if (value !== undefined) control.value = String(value)
    }

    const hints = []
    if (field.required === true) hints.push('必填（整单）')
    if (field.enum !== undefined) hints.push(`只能是 ${field.enum.join(' / ')}`)
    if (field.pattern !== undefined) hints.push(`格式 ${field.pattern}`)
    if (field.maxLength !== undefined) hints.push(`最多 ${field.maxLength} 字`)
    if (field.type === 'array') hints.push(`数组，元素是 ${field.items?.type ?? '?'}`)

    const label = el('label', { class: `field${field.type === 'boolean' ? ' checkbox' : ''}` }, [
      el('span', { text: field.name + (state.form[field.name] !== undefined ? '（来自草稿）' : '') }),
      control,
      ...hints.map((hint) => el('span', { class: 'hint', text: hint })),
    ])
    grid.append(label)
  }
  return grid
}

function collectInput(surface) {
  const input = {}
  const root = $('panel-body')
  for (const field of surface.draft.fields) {
    const node = /** @type {any} */ (root.querySelector(`[data-field="${field.name}"]`))
    if (node === null) continue
    if (field.type === 'boolean') {
      if (node.checked) input[field.name] = true
      continue
    }
    if (field.type === 'integer') {
      if (node.value === '') continue
      const number = Number(node.value)
      if (!Number.isInteger(number)) throw new Error(`${field.name} 必须是整数`)
      input[field.name] = number
      continue
    }
    if (field.type === 'array' || field.type === 'object') {
      if (node.value.trim() === '') continue
      try {
        input[field.name] = JSON.parse(node.value)
      } catch {
        throw new Error(`${field.name} 不是合法 JSON`)
      }
      continue
    }
    const value = node.value.trim()
    if (value !== '') input[field.name] = value
  }
  return input
}

function renderFacts(detail) {
  const facts = detail.facts ?? {}
  const entries = Object.entries(facts)
  const list = el('dl', { class: 'kv' })
  for (const [key, value] of entries) {
    list.append(el('dt', { text: key }), el('dd', { text: String(value) }))
  }
  return el('details', { open: 'open' }, [
    el('summary', { class: 'small', text: `任务事实（读取于 ${detail.asOf}）` }),
    ...(entries.length === 0 ? [el('p', { class: 'muted small', text: '这条任务没有可展示的标量事实' })] : [list]),
  ])
}

function renderActions(surface) {
  const actions = state.detail?.actions ?? []
  const blocked = state.detail?.blockedReason ?? null
  if (actions.length === 0) {
    return el('div', { class: 'actions' }, [
      el('span', { class: 'muted small', text: blocked === null ? '服务端此刻没有给这条任务任何动作' : `办不了：${blocked}` }),
    ])
  }
  const row = el('div', { class: 'actions' })
  for (const action of actions) {
    row.append(
      el('button', {
        class: 'btn',
        text: `${action.label ?? action.action}${action.requiresConfirmation ? '（需确认）' : ''}`,
        onclick: () => void commit(surface, action.action),
      }),
      el('span', { class: 'muted small', text: `action=${action.action}` }),
    )
  }
  return row
}

function renderConfirmation() {
  const pending = state.pending
  const list = el('dl', { class: 'kv' })
  for (const [key, value] of Object.entries(pending.summary ?? {})) {
    list.append(el('dt', { text: key }), el('dd', { text: String(value) }))
  }
  return el('div', { class: 'confirm-card confirm-final' }, [
    el('h3', { text: '确认摘要（由业务后端生成，框架只转交）' }),
    list,
    el('div', {
      class: 'hint',
      text: `一次性句柄 ${pending.confirmationId}，${pending.expiresAt ?? ''} 前有效；后端凭据没有出现在页面上。`,
    }),
    el('div', { class: 'row' }, [
      el('button', { class: 'btn', text: '确认提交', onclick: () => void confirmSubmit() }),
      el('button', {
        class: 'btn ghost-btn',
        text: '取消',
        onclick: () => {
          state.pending = null
          renderPanel()
        },
      }),
    ]),
  ])
}

// ───────────── 动作 ─────────────

async function settleProposal(surface, proposal, outcome) {
  const active = generation
  const { body } = await api('/proposals/settle', {
    method: 'POST',
    body: { sessionId: state.sessionId, proposalId: proposal.proposalId, outcome },
  })
  if (active !== generation) return
  if (body?.ok !== true) {
    toast(`采用失败：${JSON.stringify(body)}`, 'err')
    return
  }
  state.proposals.delete(surface.id)
  if (outcome === 'accepted') state.form = { ...proposal.payload }
  renderSurfaces()
  renderPanel()
  toast(outcome === 'accepted' ? '已采用：字段已填进面板，落锤仍由你按' : '已忽略这份草稿', 'ok')
}

async function commit(surface, action) {
  const active = generation
  let input
  try {
    input = collectInput(surface)
  } catch (error) {
    showFormError(String(error.message ?? error))
    return
  }
  const { status, body } = await api('/confirm', {
    method: 'POST',
    body: { sessionId: state.sessionId, taskId: state.taskId, action, input },
  })
  if (active !== generation) return
  if (status !== 200 || body?.ok !== true) {
    toast(`${body?.code ?? status}：${body?.message ?? '落锤失败'}`, 'err')
    return
  }
  if (body.needConfirmation === true) {
    state.pending = { ...body.confirmation, action, input }
    renderPanel()
    return
  }
  await afterCommit(body)
}

async function confirmSubmit() {
  const active = generation
  const pending = state.pending
  if (pending === null) return
  const { status, body } = await api('/confirm', {
    method: 'POST',
    body: {
      sessionId: state.sessionId,
      taskId: state.taskId,
      action: pending.action,
      input: pending.input,
      confirmationId: pending.confirmationId,
    },
  })
  if (active !== generation) return
  if (status !== 200 || body?.ok !== true) {
    state.pending = null
    renderPanel()
    await loadDetail()
    if (active !== generation) return
    renderPanel()
    toast(`${body?.code ?? status}：${body?.message ?? '确认失败'}`, 'err')
    return
  }
  await afterCommit(body)
}

async function afterCommit(body) {
  const active = generation
  state.pending = null
  // 先读详情再读清单：办结的任务会从开放清单消失，清单刷新时要拿到最新状态
  await loadDetail()
  if (active !== generation) return
  await loadTasks()
  if (active !== generation) return
  renderPanel()
  toast(`已提交：${JSON.stringify(body.data ?? {})}`, 'ok')
}

async function openSurface(surface, params) {
  const active = generation
  if (state.sessionId === null || stream?.readyState !== EventSource.OPEN) {
    toast('请等待事件流连接，先选中一条任务：界面动作都要落在会话上', 'err')
    return
  }
  const { body } = await callTool({ name: toolNameOf(surface), args: params, sessionId: state.sessionId })
  if (active !== generation) return
  const result = body?.result
  if (result?.status !== 'ok') {
    toast(`打开失败：${result?.message ?? JSON.stringify(body)}`, 'err')
    return
  }
}

function toolNameOf(surface) {
  const prefix = state.status?.toolPrefix ?? 'hello'
  return `${prefix}_ui_${surface.id.replace(/[.\-]/g, '_')}`
}

// ───────────── 助手模拟（dev） ─────────────

function suggestDraft() {
  const select = /** @type {HTMLSelectElement} */ ($('dev-surface'))
  const surface = state.surfaces.find((item) => item.id === select.value) ?? state.surfaces[0]
  if (surface === undefined) return
  /** @type {Record<string, any>} */
  const draft = {}
  const required = new Set(surface.draft?.required ?? [])
  for (const field of surface.draft?.fields ?? []) {
    if (!required.has(field.name) && field.required !== true) continue
    if (Array.isArray(field.enum) && field.enum.length > 0) draft[field.name] = field.enum[0]
  }
  $('dev-draft').value = JSON.stringify(draft, null, 2)
  $('dev-params').value = '{}'
}

function readJsonArea(id) {
  const node = /** @type {HTMLTextAreaElement} */ ($(id))
  const text = node.value.trim()
  if (text === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${id} 必须是 JSON 对象`)
  }
  return parsed
}

async function devTool(withDraft) {
  const active = generation
  const select = /** @type {HTMLSelectElement} */ ($('dev-surface'))
  const surface = state.surfaces.find((item) => item.id === select.value)
  if (surface === undefined) return
  const error = $('dev-error')
  error.hidden = true
  if (state.sessionId === null || stream?.readyState !== EventSource.OPEN) {
    error.textContent = '先选中任务并等待事件流连接'
    error.hidden = false
    return
  }
  try {
    const args = readJsonArea('dev-params')
    if (withDraft) args.draft = readJsonArea('dev-draft')
    const { body } = await callTool({ name: toolNameOf(surface), args, sessionId: state.sessionId })
    if (active !== generation) return
    if (body?.result?.status !== 'ok') {
      error.textContent = body?.result?.message ?? JSON.stringify(body)
      error.hidden = false
    }
  } catch (caught) {
    if (active !== generation) return
    error.textContent = String(caught.message ?? caught)
    error.hidden = false
  }
}

// ───────────── 小工具 ─────────────

function wire() {
  $('btn-refresh-tasks').addEventListener('click', () => {
    void loadTasks()
  })
  $('btn-clear-events').addEventListener('click', () => {
    $('events').replaceChildren()
  })
  $('dev-surface').addEventListener('change', suggestDraft)
  $('btn-dev-open').addEventListener('click', () => void devTool(false))
  $('btn-dev-propose').addEventListener('click', () => void devTool(true))
  $('pill-session').addEventListener('click', () => {
    if (state.sessionId === null) return
    toast(`sessionId = ${state.sessionId}（可直接给 /dev/tool 与 /agentic/confirm 用）`, 'ok')
  })
}

function showFormError(message) {
  const node = $('form-error')
  node.textContent = message
  node.hidden = false
}

let toastTimer = null
function toast(message, tone = '') {
  const node = $('toast')
  node.textContent = message
  node.className = `toast ${tone}`.trim()
  node.hidden = false
  if (toastTimer !== null) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    node.hidden = true
  }, 4200)
}

/**
 * @param {string} tag
 * @param {Record<string, any>} [props]
 * @param {Node[]} [children]
 * @returns {any}
 */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = String(value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key === 'style') node.setAttribute('style', String(value))
    else if (key === 'value') node.value = String(value)
    else if (key === 'checked') node.checked = value === true
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
    else node.setAttribute(key, String(value))
  }
  for (const child of children) node.append(child)
  return node
}

void boot()

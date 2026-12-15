import { createViewRegistry, el, VIEW_STYLES } from '../render/views.mjs'
import { answers, DEMO_UTTERANCES, VIEWS, workspaceConnection, PROTOCOL_VERSION as VERSION } from '../build/views.js'

const dev = document.body.dataset.mode === 'dev'
const views = createViewRegistry(VIEWS)
const $ = id => document.getElementById(id)
const stage = $('stage')
let active

function newMessageId(prefix) {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return prefix + '-' + cryptoApi.randomUUID()
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

function clearHosts(session) {
  if (!session) return
  for (const host of [session.mainHost, session.previewHost]) {
    if (!host) continue
    views.clear(host)
    host.remove()
  }
  session.mainHost = undefined
  session.previewHost = undefined
}

document.head.append(el('style', '', VIEW_STYLES))

async function request(url, body) {
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-agentic-protocol': String(VERSION), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok || !data.ok) throw new Error(data.message || '请求失败')
  return data
}

function log(text) {
  const item = el('li', '', text)
  item.prepend(el('time', '', new Date().toLocaleTimeString('zh-CN', { hour12: false })))
  $('log').prepend(item)
  while ($('log').children.length > 16) $('log').lastElementChild.remove()
}

// 与 DSH 共用能力声明的回答视图。每张示例卡片拥有独立的挂载和卸载周期。
function mountDemos(session) {
  if (session.mode === 'text') return
  const tools = session.specs.map(spec => spec.name)
  const demos = answers.filter(answer => answer.demo && tools.includes(answer.tool))
  if (!demos.length) return
  const configured = request('/dev/model').then(result => result.configured, () => false)
  const context = {
    sessionId: session.id, tools,
    callTool: async (name, args) => (await request('/dev/tool', { name, args, sessionId: session.id })).result,
    openUI: async input => request('/agentic/openui/open', { ...input, sessionId: session.id }),
    queryUI: async input => request('/agentic/openui/query', { ...input, sessionId: session.id }),
    openRow: async input => (await request('/agentic/openui/row', { ...input, sessionId: session.id })).result,
    opened: () => { if (session === active) session.workspace?.refresh() },
  }
  let sequence = 0
  session.demos = demos.map(answer => {
    const panel = el('section', 'answer-demo')
    const form = el('form')
    const input = el('input')
    input.value = answer.demo.question
    input.required = true
    input.setAttribute('aria-label', answer.demo.title)
    const submit = el('button', '', '生成查询卡片')
    const status = el('div', 'note')
    status.setAttribute('role', 'status')
    const host = el('div')
    form.append(input, submit)
    form.hidden = true
    configured.then(enabled => { form.hidden = !enabled })
    panel.append(el('h2', '', answer.demo.title), form, status, host)
    document.querySelector('.preview').append(panel)
    let dispose
    async function show(program, args = {}) {
      const valid = answer.programOf(JSON.stringify({ card: program }))
      if (!valid) throw new Error('查询程序未通过当前工具的组件与筛选校验')
      const callId = 'demo-' + session.id + '-' + answer.tool + '-' + (++sequence)
      status.textContent = '正在查询…'
      const { result } = await request('/dev/tool', {
        // card 与业务参数在同一次授权调用里提交，卡片只读取这次调用保存的快照。
        name: answer.tool, args: { ...args, card: program }, sessionId: session.id, callId,
      })
      if (result.status !== 'ok') throw new Error(result.message || '查询失败')
      const invocation = { callId: result.callId ?? callId, args }
      const next = el('div')
      const cleanup = answer.mount(next, valid, context, invocation)
      dispose?.()
      dispose = cleanup
      host.replaceChildren(next)
      status.textContent = '已显示同一次授权查询的结果'
    }
    void show(answer.demo.program, answer.demo.args).catch(error => { status.textContent = error.message })
    form.onsubmit = async event => {
      event.preventDefault()
      submit.disabled = true
      status.textContent = '正在生成…'
      try {
        const result = await request('/dev/generate', {
          question: input.value, sessionId: session.id, tool: answer.tool,
        })
        if (session !== active) return
        await show(result.program, result.args)
        status.textContent = '模型已生成 · ' + result.model
      } catch (error) {
        status.textContent = '生成失败 · ' + error.message
      } finally {
        submit.disabled = false
      }
    }
    return () => { dispose?.(); panel.remove() }
  })
}

function note(text, error = false) {
  if (!dev) return
  $('say-note').textContent = text
  $('say-note').dataset.error = String(error)
}

function connection(session, connected) {
  if (active !== session) return
  session.connected = connected
  $('status').textContent = connected ? '事件流已连 · v' + VERSION : '等待事件流连接'
  $('status').dataset.connected = String(connected)
  if (dev) {
    const disabled = !connected || session.busy || !session.specs?.length
    for (const button of document.querySelectorAll('#says button, #form-actions button, #runner input, #runner button, #runner select')) {
      button.disabled = disabled
    }
  }
}

// 参数表单来自工具 Schema。按钮提供可直接执行的例子，手动输入也走同一分派。
function configure(session, name, defaults = {}) {
  const spec = session.specs.find(item => item.name === name)
  $('args').replaceChildren()
  if (!spec) return
  $('tool').value = spec.name
  for (const button of $('says').children) button.setAttribute('aria-pressed', String(button.dataset.name === name))
  for (const [key, field] of Object.entries(spec.parameters.properties ?? {})) {
    const label = el('label', '', field.description || key)
    const input = el('input')
    input.name = key
    input.type = ['integer', 'number'].includes(field.type) ? 'number' : 'text'
    if (field.type === 'number') input.step = 'any'
    if (field.minimum !== undefined) input.min = field.minimum
    if (field.maximum !== undefined) input.max = field.maximum
    if (field.maxLength !== undefined) input.maxLength = field.maxLength
    input.required = spec.parameters.required?.includes(key) ?? false
    const value = defaults[key] ?? field.default
    input.value = value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
    input.placeholder = field.anyOf ? '字段对象或 JSON Patch 数组'
      : field.type === 'object' ? '{"note":"建议内容"}'
        : field.type === 'array' ? 'JSON 数组' : input.required ? '必填' : '可选'
    label.append(input)
    $('args').append(label)
  }
}

function controls(session) {
  const { specs } = session
  if (!specs.length) note('当前启用的能力没有提供文字查询工具。')
  $('tool').replaceChildren(...specs.map(spec => new Option(spec.name, spec.name)))
  const examples = DEMO_UTTERANCES.flatMap(item => {
    const spec = specs.find(s => s.surfaceId === item.surfaceId) ?? specs.find(s => s.name === item.queryTool)
    return spec ? [{ ...item, name: spec.name }] : []
  })
  for (const item of examples) {
    const button = el('button', '', item.say)
    button.dataset.name = item.name
    button.onclick = () => {
      configure(session, item.name, item.args)
      $('runner').requestSubmit()
    }
    $('says').append(button)
  }
  $('tool').onchange = () => configure(session, $('tool').value)
  mountDemos(session)
  const initial = examples.find(item => item.queryTool) ?? examples[0]
  configure(session, initial?.name ?? specs[0]?.name, initial?.args)
  $('runner').onsubmit = async event => {
    event.preventDefault()
    if (session.busy || !session.connected || session !== active) return
    const name = $('tool').value
    const spec = specs.find(s => s.name === name)
    const args = {}
    session.busy = true
    connection(session, true)
    note('正在查询…')
    log('调用 ' + name)
    try {
      for (const input of $('args').querySelectorAll('input')) {
        if (!input.value.trim()) continue
        const type = spec.parameters.properties[input.name].type
        args[input.name] = type === 'string' ? input.value : JSON.parse(input.value)
      }
      const contextRef = session.messageId ?? session.turnMessageId
      const { result } = await request('/dev/tool', {
        name, args, sessionId: session.id, ...(contextRef ? { contextRef } : {}),
      })
      if (session !== active) return
      if (result.status !== 'ok') throw new Error(result.message)
      if (result.data?.status === 'proposed') note('请在表单核对建议')
      else if (spec.kind === 'read') {
        $('answer').textContent = result.data?.summary ?? JSON.stringify(result.data, null, 2)
        $('answer').hidden = false
        stage.querySelector('.idle')?.remove()
        note('已返回文字结果')
        log('查询完成 · 无导航')
      } else {
        note(session.ack?.id === result.data.commandId ? session.ack.text : '已派发，等待界面回执')
      }
    } catch (error) {
      if (session !== active) return
      note(error.message, true)
      log('调用失败 · ' + error.message)
    } finally {
      session.busy = false
      connection(session, session.connected)
    }
  }
}

function context(session) {
  const { surface, surfaceSpec } = session.event
  return {
    surfaceSpec,
    selected: session.selection?.surface === surface ? session.selection.items : [],
    saveSelection: items => save(session, surface, items),
    formMount: session.workspace?.formMountFor(session.event),
  }
}

async function save(session, surface, items) {
  if (session !== active) return
  if (dev) $('prompt').hidden = true
  const previous = session.selection
  const result = await request('/agentic/selection', { sessionId: session.id, surface, items })
  if (active === session && previous === session.selection) selection(session, result)
}

function selection(session, event) {
  session.selection = event
  if (session.event) views.update(session.event.preview ? session.previewHost : session.mainHost, context(session))
  if (!dev) return
  if (event.items.length) $('prompt').hidden = true
  const box = $('attachment')
  box.hidden = !event.items.length
  box.textContent = '下一轮引用 · ' + event.items.map(item => item.label).join('、')
  const clear = el('button', '', '移除引用')
  clear.onclick = () => save(session, event.surface, []).catch(error => note(error.message, true))
  box.append(clear)
}

async function navigate(session, event) {
  session.event = event
  document.getElementById('back')?.remove()
  if (!event) {
    clearHosts(session)
    views.clear(stage)
    stage.replaceChildren()
    return
  }
  if (event.preview) {
    const back = el('button', '', '返回表单')
    back.id = 'back'
    back.onclick = () => session.workspace.back()
    stage.before(back)
  } else if (session.previewHost) {
    views.clear(session.previewHost)
    session.previewHost.remove()
    session.previewHost = undefined
  }
  let host
  if (event.preview) {
    if (session.mainHost) session.mainHost.hidden = true
    if (!session.previewHost) {
      session.previewHost = el('div')
      stage.append(session.previewHost)
    }
    stage.querySelector('.idle')?.remove()
    session.previewHost.hidden = false
    host = session.previewHost
  } else {
    if (!session.mainHost) {
      session.mainHost = el('div')
      stage.replaceChildren(session.mainHost)
    } else if (!stage.contains(session.mainHost)) {
      stage.replaceChildren(session.mainHost)
    }
    session.mainHost.hidden = false
    host = session.mainHost
  }
  if (dev) $('answer').hidden = true
  let status = 'unavailable'
  try {
    const view = views.render(host, event, context(session))
    if (view) status = 'applied'
    log(`navigate · ${event.surface} → ${view ?? '缺少视图'}`)
  } catch {
    views.clear(host)
    host.append(el('div', 'agentic-unknown', '视图加载失败'))
    if (typeof event.target?.params?.summary === 'string') {
      host.append(el('div', 'fallback', event.target.params.summary))
    }
  }
  if (!event.commandId) return
  try {
    await request('/agentic/navigate/ack', { sessionId: session.id, commandId: event.commandId, status })
    if (session !== active || session.event !== event) return
    const text = status === 'applied' ? '视图已挂载' : '视图不可用'
    session.ack = { id: event.commandId, text }
    note(text, status !== 'applied')
    log('ack · ' + status)
  } catch (error) {
    if (active === session) log('回执失败 · ' + error.message)
  }
}

async function openSession(id, mode) {
  // 每次切换都生成新对象。A → B → A 时，第一次 A 的迟到响应也不能更新当前面板。
  active?.source?.close()
  active?.workspace?.close()
  for (const dispose of active?.demos ?? []) dispose()
  clearHosts(active)
  $('back')?.remove()
  $('tasks')?.replaceChildren()
  const session = { id, mode, connected: false, messageId: undefined, turnMessageId: undefined }
  active = session
  views.clear(stage)
  $('log').replaceChildren()
  if (dev) {
    for (const key of ['prompt', 'attachment', 'answer']) {
      $(key).hidden = true
      $(key).replaceChildren()
    }
    for (const key of ['says', 'args', 'tool']) $(key).replaceChildren()
    for (const key of ['visual', 'text']) $(key).setAttribute('aria-pressed', String(key === mode))
    $('session').textContent = id
    note('可直接点击提问，也可以修改参数后运行。')
  }
  connection(session, false)
  const idle = el('div', 'idle')
  idle.append(el('strong', '', mode === 'text' ? '等待文字查询' : '等待界面请求'),
    el('span', '', dev ? '运行工具后，结果将出现在这里' : '请在工作台会话里提问'))
  stage.append(idle)
  try {
    const query = '?sessionId=' + encodeURIComponent(id)
    const { surfaces } = await request('/agentic/surfaces' + query)
    if (active !== session) return
    if (dev) {
      const tools = await request('/dev/tools' + query)
      if (active !== session) return
      session.specs = tools.specs
      controls(session)
      connection(session, false)
    }
    session.workspace = workspaceConnection(id, {
      render: event => void navigate(session, event),
      error: log,
      focus: target => void openSession(target, mode),
      tasks: ({ tasks, continuous }) => {
        if (!dev) return
        const node = $('tasks')
        node.replaceChildren(el('h2', '', '待办 · ' + tasks.length))
        function add(title, params) {
          const button = el('button', '', title)
          button.onclick = () => session.workspace.choose(params)
          node.append(button)
        }
        for (const task of tasks) add(task.title, { taskId: task.id })
        if (continuous) add('停止连续办理', { stop: true })
        else if (tasks.length) add('依次办理', { next: true })
      },
    })
    const source = new EventSource('/agentic/events' + query +
      '&connectionId=' + encodeURIComponent(session.workspace.connectionId) + '&protocol=' + VERSION)
    session.source = source
    source.onopen = () => {
      if (session !== active) return
      connection(session, true)
      session.workspace.connect(dev && surfaces.some(s => s.id === 'ticket.detail'))
      log('事件流已连 · ' + id)
      // 先订阅再读快照，避免在切换和断线期间丢失引用变化。
      const previous = session.selection
      request((dev ? '/dev/tools' : '/agentic/workspace') + query).then(data => {
        if (session !== active || session.selection !== previous) return
        if (data.selection || previous) selection(session, data.selection ?? { items: [], surface: null })
      }).catch(error => {
        if (session === active) log('引用恢复失败 · ' + error.message)
      })
    }
    source.onerror = () => connection(session, false)
    source.onmessage = message => {
      if (session !== active) return
      const event = JSON.parse(message.data)
      if (event.sessionId !== id) return
      session.workspace.receive(event)
      if (event.kind === 'selection-changed') {
        selection(session, event)
        log('selection-changed · ' + event.items.length + ' 项')
      }
    }
  } catch (error) {
    if (active === session) stage.textContent = error.message
  }
}

async function prompt(consume) {
  const session = active
  if (!session) return
  try {
    const previewId = session.messageId ?? session.turnMessageId
    const result = consume
      ? await request('/dev/prompt', {
          sessionId: session.id,
          ...(session.messageId ? { messageId: session.messageId } : {}),
        })
      : await request('/dev/context?sessionId=' + encodeURIComponent(session.id) +
          (previewId ? '&messageId=' + encodeURIComponent(previewId) : ''))
    if (active !== session) return
    $('prompt').textContent = result.text || '当前会话无额外提示词'
    $('prompt').hidden = false
    if (consume) {
      session.turnMessageId = result.messageId
      session.messageId = undefined
      log('模拟下一轮 · 已组装提示词')
    } else {
      log('预览提示词 · 保留快照与选中项')
    }
  } catch (error) {
    if (session === active) note(error.message, true)
  }
}

async function captureForm() {
  const session = active
  if (!session?.workspace || session.busy || session.event?.preview) {
    note(session?.event?.preview ? '请先返回表单再捕获快照' : '当前没有可捕获的表单', true)
    return
  }
  const messageId = newMessageId('msg')
  session.busy = true
  connection(session, session.connected)
  try {
    const result = await session.workspace.captureForm(messageId)
    if (active !== session) return
    if (!result) {
      note('当前没有已绑定的表单', true)
      return
    }
    session.messageId = messageId
    session.turnMessageId = undefined
    note('已捕获当前表单快照 · 可预览提示词或模拟下一轮')
    log('capture-form · ' + messageId)
  } catch (error) {
    if (session === active) note(error.message, true)
  } finally {
    session.busy = false
    connection(session, session.connected)
  }
}

async function referenceForm() {
  const session = active
  if (!session?.workspace || session.busy || session.event?.preview) {
    note(session?.event?.preview ? '请先返回表单再引用' : '当前没有可引用的表单', true)
    return
  }
  session.busy = true
  connection(session, session.connected)
  try {
    const result = await session.workspace.referenceForm()
    if (active !== session) return
    if (!result?.armed) {
      note('当前没有已绑定的表单', true)
      return
    }
    session.messageId = undefined
    session.turnMessageId = undefined
    note('已引用当前表单，下一条消息进入时会读取当时的表单快照')
    log('reference-form')
  } catch (error) {
    if (session === active) note(error.message, true)
  } finally {
    session.busy = false
    connection(session, session.connected)
  }
}

async function boot() {
  const status = await request('/agentic/status')
  if (status.protocolVersion !== VERSION) throw new Error('协议版本不一致')
  if (!dev) {
    const id = new URLSearchParams(location.search).get('sessionId')
    if (!id) throw new Error('请从工作台打开当前会话的独立页面')
    return openSession(id, 'live')
  }
  for (const mode of ['visual', 'text']) {
    const { sessionId } = await request('/dev/session?mode=' + mode, {})
    $(mode).onclick = () => {
      if (active?.id !== sessionId) void openSession(sessionId, mode)
    }
  }
  $('peek').onclick = () => void prompt(false)
  $('consume').onclick = () => void prompt(true)
  $('capture-form').onclick = () => void captureForm()
  $('reference-form').onclick = () => void referenceForm()
  $('visual').click()
}

boot().catch(error => { $('status').textContent = '无法连接'; stage.textContent = error.message })

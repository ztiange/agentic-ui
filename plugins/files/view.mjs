// @ts-check
/**
 * 文件浏览页：表格内容全部来自 navigate 事件的 params，壳不自己读盘、不自己排序。
 *
 * 「添加到对话」照 IDE 的 Add to Chat：先在表格里勾选（本地状态，不发请求），再按按钮
 * 交给壳 POST `/agentic/selection`；已加入的项列成 chips，可逐项移除或清空。
 * 选中是待发附件：只随下一条消息带入一次（框架的「界面选中」prompt 段），发送后即消费 ——
 * 视图只调 `ctx.saveSelection`，协议、栅栏与错误提示归壳。
 *
 * 目录在前、文件在后；条目相对项目根显示，点开别的目录目前只能重新对助手说。
 */
import { el } from '../../workspace/render/views.mjs'
import { clockOf, short, sizeOf, stampOf } from '../../workspace/render/format.mjs'

/**
 * @typedef {{ id: string, label: string }} SelectedItem
 * @typedef {{
 *   surfaceSpec?: { selection?: { noun?: string, max?: number } | null } | null,
 *   selected?: SelectedItem[],
 *   saveSelection?: (items: SelectedItem[]) => Promise<void>,
 * }} ViewContext
 */

export const filesView = {
  name: 'files',
  /**
   * @param {Record<string, any>} event
   * @param {ViewContext} [ctx]
   * @returns {Element}
   */
  render(event, ctx) {
    const params = event?.target?.params ?? {}
    const entries = Array.isArray(params.entries) ? params.entries : []
    const spec = ctx?.surfaceSpec?.selection ?? null
    const selectable = spec !== null && ctx?.saveSelection !== undefined
    const max = typeof spec?.max === 'number' ? spec.max : 20
    const rootPath = typeof params.rootPath === 'string' ? params.rootPath : ''

    // 已加入对话（由壳持有）：id → 条目；本地勾选是「还没加」的那一批
    /** @type {Map<string, SelectedItem>} */
    const joined = new Map((ctx?.selected ?? []).map((item) => [String(item.id), { id: String(item.id), label: String(item.label ?? item.id) }]))
    /** @type {Set<string>} */
    const picked = new Set()
    /** 文件相对路径 → 提交给框架的定位 id（模型据此读文件，不靠猜） */
    const idOf = (/** @type {string} */ rel) => (rootPath === '' ? rel : `${rootPath.replace(/\/+$/, '')}/${rel}`)

    const card = el('div', 'agentic-files')

    const head = el('div', 'agentic-files-head')
    const dirLabel = String(params.path ?? '.')
    const ext = Array.isArray(params.ext) ? params.ext.map((/** @type {unknown} */ item) => String(item)) : []
    const parts = [`${entries.length} 项`]
    if (params.truncated === true) parts.push(`共 ${String(params.total ?? '?')} 项，只显示前 ${entries.length} 项`)
    if (ext.length > 0) parts.push(`只看 .${ext.join(' / .')}（目录始终列出）`)
    head.append(el('strong', '', dirLabel === '.' ? './' : `${dirLabel}/`), el('span', '', parts.join(' · ')))
    card.append(head)

    /** 每一行待同步的「是否已加入」状态。 */
    /** @type {{ tr: HTMLTableRowElement, rel: string }[]} */
    const rowStates = []
    /** @type {Map<string, HTMLInputElement>} */
    const boxes = new Map()
    card.append(entries.length === 0 ? el('p', 'agentic-meta', '这个目录下没有匹配的条目') : table(entries, rowStates, boxes, selectable, onToggle))

    // ── 操作区：勾选状态 →「添加到对话」；已加入的 chips 可移除 ──
    const note = el('p', 'agentic-note', '')
    note.hidden = true
    const chipsRow = el('div', 'agentic-chips')
    const chipsLabel = el('span', 'agentic-chips-label', '')
    const clearButton = el('button', 'agentic-chip-clear', '清空')
    clearButton.type = 'button'
    const actions = el('div', 'agentic-actions')
    const addButton = el('button', 'agentic-add', '')
    addButton.type = 'button'
    const joinedNote = el('span', 'agentic-meta', '')

    if (selectable) {
      actions.append(addButton)
      card.append(actions, chipsRow, note)
    }

    addButton.addEventListener('click', () => {
      /** @type {Map<string, SelectedItem>} */
      const merged = new Map(joined)
      for (const rel of picked) merged.set(idOf(rel), { id: idOf(rel), label: rel })
      if (merged.size > max) {
        showNote(`一次最多 ${max} 项，先移除几个再加`)
        return
      }
      addButton.disabled = true
      void save([...merged.values()]).then((ok) => {
        if (ok) {
          joined.clear()
          for (const [key, item] of merged) joined.set(key, item)
          picked.clear()
          for (const box of boxes.values()) box.checked = false
        }
        sync()
      })
    })

    clearButton.addEventListener('click', () => {
      void save([]).then((ok) => {
        if (ok) joined.clear()
        sync()
      })
    })

    /** @param {string} id */
    function onRemove(id) {
      const next = [...joined.values()].filter((item) => item.id !== id)
      void save(next).then((ok) => {
        if (ok) joined.delete(id)
        sync()
      })
    }

    /**
     * 把最新一批选中交给壳；成功返回 true 并由调用方更新本地回显。
     * @param {SelectedItem[]} items
     * @returns {Promise<boolean>}
     */
    async function save(items) {
      if (ctx?.saveSelection === undefined) return false
      try {
        await ctx.saveSelection(items)
        note.hidden = true
        return true
      } catch (error) {
        showNote(`没加上：${String(/** @type {any} */ (error)?.message ?? error)}`)
        return false
      }
    }

    /** @param {string} text */
    function showNote(text) {
      note.hidden = false
      note.textContent = text
    }

    /** @param {HTMLInputElement} box */
    function onToggle(box) {
      const rel = String(box.dataset.rel ?? '')
      if (rel === '') return
      if (box.checked) {
        if (picked.size >= max) {
          box.checked = false
          showNote(`一次最多 ${max} 项，先移除几个再加`)
          return
        }
        picked.add(rel)
      } else {
        picked.delete(rel)
      }
      sync()
    }

    /** 行标记、按钮文案与 chips 一起刷新：状态只有这一份，别在别处再算一遍。 */
    function sync() {
      if (!selectable) return
      addButton.textContent = picked.size === 0 ? '添加到对话' : `添加到对话（${picked.size}）`
      addButton.disabled = picked.size === 0
      for (const { tr, rel } of rowStates) tr.classList.toggle('agentic-in-chat', joined.has(idOf(rel)))
      chipsRow.replaceChildren()
      joinedNote.textContent = joined.size === 0 ? '' : `已加入 ${joined.size} 项 · 随下一条消息带入`
      actions.replaceChildren(addButton, joinedNote)
      if (joined.size > 0) {
        chipsLabel.textContent = '已加入对话'
        chipsRow.append(chipsLabel)
        for (const item of joined.values()) chipsRow.append(chip(item, onRemove))
        chipsRow.append(clearButton)
      }
    }

    sync()
    card.append(
      el('span', 'agentic-meta', `项目根 ${String(params.root ?? '—')} · ${String(event?.surface ?? '—')} · 会话 ${short(event?.sessionId)} · ${clockOf(params.at ?? new Date().toISOString())}`),
    )
    return card
  },
}

/**
 * @param {any[]} entries
 * @param {{ tr: HTMLTableRowElement, rel: string }[]} rowStates
 * @param {Map<string, HTMLInputElement>} boxes
 * @param {boolean} selectable
 * @param {(box: HTMLInputElement) => void} onToggle
 * @returns {HTMLTableElement}
 */
function table(entries, rowStates, boxes, selectable, onToggle) {
  const node = el('table')
  const head = el('tr')
  if (selectable) head.append(el('th', 'agentic-pick-cell', ''))
  for (const label of ['名称', '类型', '大小', '修改时间']) head.append(el('th', '', label))
  const thead = el('thead')
  thead.append(head)
  const tbody = el('tbody')
  for (const entry of entries) tbody.append(row(entry, rowStates, boxes, selectable, onToggle))
  node.append(thead, tbody)
  return /** @type {HTMLTableElement} */ (node)
}

/**
 * @param {any} entry
 * @param {{ tr: HTMLTableRowElement, rel: string }[]} rowStates
 * @param {Map<string, HTMLInputElement>} boxes
 * @param {boolean} selectable
 * @param {(box: HTMLInputElement) => void} onToggle
 * @returns {HTMLTableRowElement}
 */
function row(entry, rowStates, boxes, selectable, onToggle) {
  const tr = el('tr')
  const isDir = entry?.kind === 'dir'
  const rel = String(entry?.rel ?? '')
  if (selectable) {
    const cell = el('td', 'agentic-pick-cell')
    if (!isDir && rel !== '') {
      const box = el('input', 'agentic-pick')
      box.type = 'checkbox'
      box.dataset.rel = rel
      box.title = `把 ${rel} 添加到对话`
      box.addEventListener('change', () => onToggle(box))
      boxes.set(rel, box)
      cell.append(box)
    }
    tr.append(cell)
  }
  const name = el('td', isDir ? 'agentic-dir' : '')
  name.textContent = isDir ? `${String(entry?.name ?? '—')}/` : String(entry?.name ?? '—')
  tr.append(
    name,
    el('td', 'agentic-size', isDir ? '目录' : '文件'),
    el('td', 'agentic-size', isDir ? '—' : sizeOf(entry?.size)),
    el('td', 'agentic-size', isDir ? '—' : stampOf(entry?.modifiedAt)),
  )
  if (!isDir && rel !== '') rowStates.push({ tr, rel })
  return /** @type {HTMLTableRowElement} */ (tr)
}

/**
 * @param {{ id: string, label: string }} item
 * @param {(id: string) => void} onRemove
 * @returns {HTMLElement}
 */
function chip(item, onRemove) {
  const node = el('span', 'agentic-chip')
  node.append(el('span', '', item.label))
  const remove = el('button', 'agentic-chip-x', '×')
  remove.type = 'button'
  remove.title = '移出对话'
  remove.addEventListener('click', () => onRemove(item.id))
  node.append(remove)
  return node
}

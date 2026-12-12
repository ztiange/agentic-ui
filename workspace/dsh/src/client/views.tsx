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
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { clockOf, fixed, messageOf, numberOrNull, readTextList, short, signed, sizeOf, stampOf, trendOf } from './format'

/** 行情面的一行：数字一律可能是 null（停牌、接口没给），界面上显示成「—」而不是编一个值。 */
interface Quote {
  symbol: string
  name: string
  price: number | null
  change: number | null
  changePct: number | null
  tradedAt: string | null
}

/**
 * 「界面选中」的壳侧接口，与 DOM view 的 `ViewContext` 同形：
 * 面声明（selection 规格）、已加入对话的条目、提交函数（一次整体覆盖，空数组 = 清空）。
 */
export interface SelectionContext {
  surfaceSpec?: { selection?: { noun?: string; max?: number } | null } | null
  selected?: { id: string; label: string }[]
  saveSelection?: (items: { id: string; label: string }[]) => Promise<void>
}

export interface ClientView {
  /** 与 navigate 目标上的 `view` 同名 */
  name: string
  render: (event: any, ctx?: SelectionContext) => ReactNode
}

/** 问候页：一个框一句话。内容全部来自事件，壳不知道「谁是张三」。 */
const helloView: ClientView = {
  name: 'hello',
  render(event) {
    const params = event?.target?.params ?? {}
    return (
      <div className="hw-card">
        <strong>{String(params.message ?? '（这一面没有带内容）')}</strong>
        <span>
          {String(event?.surface ?? '—')} · 会话 {short(String(event?.sessionId ?? ''))} ·{' '}
          {typeof params.opens === 'number' ? `第 ${params.opens} 次打开` : '—'} · {clockOf(new Date().toISOString())}
        </span>
      </div>
    )
  },
}

/**
 * 行情页：左栏只有 360px，所以只放最要紧的四列（名称/代码、最新、涨跌、涨跌幅）；
 * 完整八列在独立壳的同一份 view 里。表里的每个字都来自事件，壳不自己取数、不自己算涨跌。
 */
const quotesView: ClientView = {
  name: 'quotes',
  render(event) {
    const params = event?.target?.params ?? {}
    const quotes = readQuotes(params.quotes)
    const notes: string[] = []
    const unresolved = readTextList(params.unresolved)
    const missing = readTextList(params.missing)
    const skipped = readTextList(params.skipped)
    if (unresolved.length > 0) notes.push(`没认出来的标的：${unresolved.join('、')}`)
    if (missing.length > 0) notes.push(`接口没给数据的代码：${missing.join('、')}`)
    if (skipped.length > 0) notes.push(`一次最多查 8 个，没查：${skipped.join('、')}`)
    const tradedAt = quotes.length > 0 ? quotes.at(0)?.tradedAt ?? null : null

    return (
      <div className="hw-quotes">
        <div className="hw-quotes-head">
          <strong>{params.defaulted === true ? '行情快照 · 默认看板' : '行情快照'}</strong>
          <span>
            {String(params.source ?? '来源未知')} · 行情时点 {tradedAt ?? '—'} · 读取于 {clockOf(String(params.asOf ?? ''))}
          </span>
        </div>
        <table>
          <thead>
            <tr>
              <th>名称 / 代码</th>
              <th>最新</th>
              <th>涨跌</th>
              <th>涨跌幅</th>
            </tr>
          </thead>
          <tbody>
            {quotes.map((quote) => (
              <tr key={quote.symbol}>
                <td>
                  <span className="hw-name">{quote.name}</span>
                  {/* 解析结果必须看得见：裸代码有歧义，名称与代码一起显示 */}
                  <span className="hw-code">{quote.symbol}</span>
                </td>
                <td className={trendOf(quote.change)}>{fixed(quote.price)}</td>
                <td className={trendOf(quote.change)}>{signed(quote.change)}</td>
                <td className={trendOf(quote.change)}>{signed(quote.changePct, '%')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {notes.length === 0 ? null : <p className="hw-note">{notes.join('；')}</p>}
        <span>
          {String(event?.surface ?? '—')} · 会话 {short(String(event?.sessionId ?? ''))} ·{' '}
          {clockOf(new Date().toISOString())}
        </span>
      </div>
    )
  },
}

/** 文件面的一行：目录与文件混排，目录在前（排序在插件里做，壳不重排）。 */
interface FileEntry {
  name: string
  kind: 'dir' | 'file'
  rel: string
  size: number | null
  modifiedAt: string | null
}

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
function FilesCard(props: { event: any; ctx?: SelectionContext }): ReactNode {
  const { event, ctx } = props
  const params = event?.target?.params ?? {}
  const entries = readEntries(params.entries)
  const ext = readTextList(params.ext)
  const dirLabel = String(params.path ?? '.')
  const rootPath = typeof params.rootPath === 'string' ? params.rootPath : ''
  const spec = ctx?.surfaceSpec?.selection ?? null
  const max = typeof spec?.max === 'number' ? spec.max : 20
  const selectable = spec !== null && ctx?.saveSelection !== undefined
  const joined = ctx?.selected ?? []
  /** 文件相对路径 → 提交给框架的定位 id（模型据此读文件，不靠猜）。 */
  const idOf = (rel: string): string => (rootPath === '' ? rel : `${rootPath.replace(/\/+$/, '')}/${rel}`)
  const joinedIds = useMemo(() => new Set(joined.map((item) => item.id)), [joined])
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const parts = [`${entries.length} 项`]
  if (params.truncated === true) parts.push(`共 ${String(params.total ?? '?')} 项，只显示前 ${entries.length} 项`)
  if (ext.length > 0) parts.push(`只看 .${ext.join(' / .')}`)

  /** 一次整体提交；成功后由壳更新 `ctx.selected`，本地勾选清空，失败就地提示。 */
  async function submit(items: { id: string; label: string }[]): Promise<void> {
    const save = ctx?.saveSelection
    if (save === undefined) return
    setBusy(true)
    try {
      await save(items)
      setPicked([])
      setNote(null)
    } catch (error) {
      setNote(`没加上：${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  function toggle(rel: string, checked: boolean): void {
    if (checked) {
      if (picked.length >= max) {
        setNote(`一次最多 ${max} 项，先移除几个再加`)
        return
      }
      setPicked((previous) => [...previous, rel])
    } else {
      setPicked((previous) => previous.filter((item) => item !== rel))
    }
  }

  function addPicked(): void {
    if (picked.length === 0) return
    const merged = [...joined]
    for (const rel of picked) {
      const id = idOf(rel)
      if (!merged.some((item) => item.id === id)) merged.push({ id, label: rel })
    }
    if (merged.length > max) {
      setNote(`一次最多 ${max} 项，先移除几个再加`)
      return
    }
    void submit(merged)
  }

  return (
    <div className="hw-files">
      <div className="hw-files-head">
        <strong>{dirLabel === '.' ? './' : `${dirLabel}/`}</strong>
        <span>{parts.join(' · ')}</span>
      </div>
      {entries.length === 0 ? (
        <p className="hw-note">这个目录下没有匹配的条目</p>
      ) : (
        <table>
          <thead>
            <tr>
              {selectable ? <th /> : null}
              <th>名称</th>
              <th>大小</th>
              <th>修改时间</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={`${entry.kind}:${entry.rel}`} className={joinedIds.has(idOf(entry.rel)) ? 'hw-in-chat' : undefined}>
                {selectable ? (
                  <td className="hw-pick-cell">
                    {entry.kind === 'file' && entry.rel !== '' ? (
                      <input
                        type="checkbox"
                        className="hw-pick"
                        checked={picked.includes(entry.rel)}
                        onChange={(change) => toggle(entry.rel, change.currentTarget.checked)}
                        title={`把 ${entry.rel} 添加到对话`}
                      />
                    ) : null}
                  </td>
                ) : null}
                <td className={entry.kind === 'dir' ? 'hw-dir' : undefined}>
                  {entry.kind === 'dir' ? `${entry.name}/` : entry.name}
                </td>
                <td className="hw-dim">{entry.kind === 'dir' ? '—' : sizeOf(entry.size)}</td>
                <td className="hw-dim">{entry.kind === 'dir' ? '—' : stampOf(entry.modifiedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {selectable ? (
        <div className="hw-actions">
          <button type="button" className="hw-add" disabled={busy || picked.length === 0} onClick={addPicked}>
            {picked.length === 0 ? '添加到对话' : `添加到对话（${picked.length}）`}
          </button>
          {joined.length === 0 ? null : <span className="hw-dim">已加入 {joined.length} 项 · 在输入框上方查看/移除</span>}
        </div>
      ) : null}
      {note === null ? null : <p className="hw-note">{note}</p>}
      <span>
        {String(event?.surface ?? '—')} · 会话 {short(String(event?.sessionId ?? ''))} ·{' '}
        {clockOf(new Date().toISOString())}
      </span>
    </div>
  )
}

const filesView: ClientView = {
  name: 'files',
  render(event, ctx) {
    return <FilesCard event={event} ctx={ctx} />
  },
}

/** ↓ 加一个页面：加一条 */
export const VIEWS: ClientView[] = [helloView, quotesView, filesView]

/** 按事件里的 view 名取渲染函数；未知返回 null，由面板画兜底。 */
export function viewOf(event: any): ClientView | null {
  const name = typeof event?.target?.view === 'string' ? event.target.view : ''
  return VIEWS.find((view) => view.name === name) ?? null
}

/** 未知 view 的兜底：说清是哪个面、哪个 view，人要能分辨「没装插件」与「插件出错」。 */
export function UnknownView(props: { event: any }): ReactNode {
  return (
    <div className="hw-unknown">
      <strong>这个面没有对应的视图实现</strong>
      <span>
        面 {String(props.event?.surface ?? '—')} · view {String(props.event?.target?.view ?? '—')}
      </span>
      <span>会话 {short(String(props.event?.sessionId ?? ''))}</span>
    </div>
  )
}

/** 事件里的 entries → 界面用的行；不认识的一律按文件、值收成 null。`rel` 是「添加到对话」的键。 */
function readEntries(raw: unknown): FileEntry[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item: any) => ({
    name: String(item?.name ?? '—'),
    kind: item?.kind === 'dir' ? 'dir' : 'file',
    rel: typeof item?.rel === 'string' ? item.rel : '',
    size: numberOrNull(item?.size),
    modifiedAt: typeof item?.modifiedAt === 'string' ? item.modifiedAt : null,
  }))
}

/** 事件里的 quotes → 界面用的行；任何不是有限数字的字段都收成 null。 */
function readQuotes(raw: unknown): Quote[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item: any) => ({
    symbol: String(item?.symbol ?? ''),
    name: String(item?.name ?? '—'),
    price: numberOrNull(item?.price),
    change: numberOrNull(item?.change),
    changePct: numberOrNull(item?.changePct),
    tradedAt: typeof item?.tradedAt === 'string' ? item.tradedAt : null,
  }))
}

/**
 * 页面样式：与 `workspace/render/views.mjs` 的 VIEW_STYLES 同一套视觉，
 * 但类名带 `hw-` 前缀（集成壳左栏），注入与否都只影响自己的面板。
 */
export const VIEW_STYLES = `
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
`

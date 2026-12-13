import { useState } from 'react'
import { defineRenderer, type Infer, type RendererProps } from '../../src/client.ts'
import { listing } from './schema.ts'
import { styles } from './style.client.ts'

function size(bytes?: number) {
  if (bytes === undefined) return '—'
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return bytes + ' B'
}

function FileIcon({ folder }: { folder: boolean }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none">
    {folder ? <path d="M1 5a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2Z" fill="#e1a442"/> :
      <path d="M4 2h8l4 4v12H4zM11 2v5h5M7 10h6m-6 3h5" stroke="#6986b8" strokeWidth="1.4" strokeLinejoin="round"/>}
  </svg>
}

export function FilesCard({ data, surfaceSpec, selected = [], saveSelection }: RendererProps<Infer<typeof listing>>) {
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selection = surfaceSpec?.selection
  const selectable = !!selection && !!saveSelection
  const limit = selection?.max ?? 20
  const idOf = (rel: string) => data.rootPath.replace(/\/+$/, '') + '/' + rel
  const joined = new Set(selected.map(item => item.id))
  const pending = picked.filter(rel => !joined.has(idOf(rel)))

  async function save(items: typeof selected) {
    if (busy || !saveSelection) return
    if (items.length > limit) return setError(`最多加入 ${limit} 个文件，请先移除几项`)
    setBusy(true)
    setError('')
    try {
      await saveSelection(items)
      setPicked([])
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存引用失败')
    } finally {
      setBusy(false)
    }
  }

  return <article className="agentic-files">
    <style>{styles}</style>
    <header><strong>{data.root} / {data.path === '.' ? '' : data.path + '/'}</strong>
      <span>{data.total} 项{data.truncated && ` · 仅显示前 ${data.entries.length} 项`}</span>
    </header>
    {!!data.ext.length && <p>筛选 .{data.ext.join(' / .')} · 包含所有目录</p>}
    {!data.entries.length ? <p>这个目录下没有匹配的条目</p> :
    <div className="af-scroll"><table>
      <thead><tr><th>名称</th><th>大小</th><th>修改时间</th></tr></thead>
      <tbody>{data.entries.map(entry => {
        const folder = entry.kind === 'dir'
        const added = joined.has(idOf(entry.rel))
        const checked = picked.includes(entry.rel)
        return <tr key={entry.rel} className={added ? 'agentic-in-chat' : ''}>
          <td><label>
            {selectable && !folder && <input type="checkbox" className="agentic-pick"
              checked={added || checked} disabled={busy || added || (!checked && selected.length + pending.length >= limit)}
              onChange={() => setPicked(current => checked ? current.filter(rel => rel !== entry.rel) : [...current, entry.rel])}/>}
            <FileIcon folder={folder}/><span>{entry.name}{folder && '/'}</span>
          </label></td>
          <td>{size(entry.size)}</td>
          <td>{entry.modifiedAt ? new Date(entry.modifiedAt).toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
          }) : '—'}</td>
        </tr>
      })}</tbody>
    </table></div>}
    {selectable && <footer>
      <div><span>{selected.length + pending.length} / {limit} 个文件</span>
        <button type="button" className="agentic-add" disabled={busy || !pending.length}
          onClick={() => void save([...selected, ...pending.map(label => ({ id: idOf(label), label }))])}>
          {busy ? '保存中…' : '添加到对话' + (pending.length ? `（${pending.length}）` : '')}
        </button>
      </div>
      {!!selected.length && <div className="af-chips">
        {selected.map(item => <button key={item.id} className="agentic-chip" type="button" disabled={busy}
          aria-label={'移除 ' + item.label} onClick={() => void save(selected.filter(other => other.id !== item.id))}>
          {item.label} ×
        </button>)}
        <button type="button" disabled={busy} className="agentic-chip-clear" onClick={() => void save([])}>清空</button>
      </div>}
    </footer>}
    {error && <p role="alert">{error}</p>}
  </article>
}

export default defineRenderer({
  id: 'files', schema: listing, component: FilesCard,
  examples: [{ surfaceId: 'files.browse', say: '看看这个项目有哪些文件', args: {} }],
})

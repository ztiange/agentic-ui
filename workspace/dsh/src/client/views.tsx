import { useSyncExternalStore, type ReactNode } from 'react'
import type { ViewContext } from '../../../../src/client.ts'
import { renderers } from '../../../build/registry.ts'
import { createRendererRegistry } from './registry'
import { short } from './format'

export type SelectionContext = ViewContext

const registry = createRendererRegistry(renderers)
export const registerRenderers = registry.registerRenderers

export function useView(event: any) {
  const available = useSyncExternalStore(registry.subscribe, registry.snapshot)
  return available.find(renderer => renderer.id === event?.target?.view) ?? null
}

export function supportsStandalone(event: any) {
  return !event || renderers.some(renderer => renderer.id === event?.target?.view)
}

/** 未知 view 的兜底：说清是哪个面、哪个 view，人要能分辨「没装插件」与「插件出错」。 */
export function UnknownView(props: { event: any }): ReactNode {
  const summary = props.event?.target?.params?.summary
  if (typeof summary === 'string') {
    return <div className="hw-unknown"><strong>视图不可用，已显示文字摘要</strong>
      <span style={{ whiteSpace: 'pre-line' }}>{summary}</span></div>
  }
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

export const VIEW_STYLES = `
.hw-chips-label { font-size: 10px; color: #6b7684; }
.hw-chip { max-width: 100%; overflow-wrap: anywhere; display: inline-flex; align-items: center; gap: 2px; padding: 2px 4px 2px 8px; border: 1px solid #bfe3d2; border-radius: 999px; background: #f0f9f4; font-size: 11px; }
.hw-chip-x { padding: 0 4px; border: none; background: none; color: #6b7684; font-size: 12px; line-height: 1; cursor: pointer; }
.hw-chip-x:hover:not(:disabled) { color: #b3261e; }
.hw-chip-clear { padding: 2px 8px; border: 1px solid #d5dae1; border-radius: 999px; background: #fff; color: #6b7684; font-size: 10px; cursor: pointer; }
.hw-chip-x:disabled, .hw-chip-clear:disabled { opacity: 0.5; cursor: not-allowed; }
.hw-unknown { display: flex; flex-direction: column; gap: 6px; padding: 16px; border: 1px dashed #d5dae1; border-radius: 10px; background: #fff; color: #6b7684; font-size: 11px; }
.hw-unknown strong { font-size: 13px; color: #9a5b00; }
`

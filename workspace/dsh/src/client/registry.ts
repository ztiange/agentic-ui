import type { Renderer } from '../../../../src/client.ts'

/** Cordis 可以在面板首次渲染之后激活应用。每次完整注册、注销后只通知一次。 */
export function createRendererRegistry(builtins: Renderer[]) {
  const applications = new Map<string, Renderer[]>()
  const listeners = new Set<() => void>()
  let current = builtins
  function refresh() {
    current = builtins.concat(...applications.values())
    for (const notify of listeners) notify()
  }
  function registerRenderers(id: string, group: Renderer[]) {
    if (applications.has(id)) throw new Error('重复应用 ' + id)
    const ids = new Set(current.map(item => item.id))
    for (const renderer of group) {
      if (!renderer.id || typeof renderer.render !== 'function') throw new Error('无效的视图 ' + id)
      if (ids.has(renderer.id)) throw new Error('重复注册视图 ' + renderer.id)
      ids.add(renderer.id)
    }
    const owned = group.slice()
    applications.set(id, owned)
    refresh()
    return () => {
      if (applications.get(id) !== owned) return
      applications.delete(id)
      refresh()
    }
  }
  return {
    registerRenderers,
    snapshot: () => current,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
  }
}

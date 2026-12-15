import test from 'node:test'
import assert from 'node:assert/strict'
import { createViewRegistry } from '../workspace/render/views.mjs'

function container() {
  return {
    children: [] as any[],
    replaceCount: 0,
    replaceChildren(...nodes: any[]) {
      this.children = nodes
      this.replaceCount += 1
    },
  }
}

test('同一视图与同一表单实例刷新时只更新，不重建节点', () => {
  const order: string[] = []
  const updates: Array<{ ctx: any, event: any }> = []
  const node = { kind: 'form-node' } as unknown as Element
  const registry = createViewRegistry([{
    name: 'demo.form',
    render(event: any) {
      order.push('render:' + event.marker)
      return {
        node,
        dispose() { order.push('dispose') },
        update(ctx: any, nextEvent: any) { updates.push({ ctx, event: nextEvent }) },
      }
    },
  }])
  const host = container()
  const first = {
    sessionId: 's1', surface: 'demo.form', target: { view: 'demo.form' },
    form: { instanceId: 'instance-1', editing: { supported: true, ready: true } }, marker: 1,
  }
  const second = {
    ...first,
    form: { instanceId: 'instance-1', editing: { supported: true, ready: true, proposal: {} } }, marker: 2,
  }
  assert.equal(registry.render(host as any, first, { selected: [] } as any), 'demo.form')
  assert.deepEqual(host.children, [node])
  assert.ok(host.replaceCount > 0)
  const initialReplaceCount = host.replaceCount
  assert.equal(registry.render(host as any, second, { selected: ['x'] } as any), 'demo.form')
  assert.deepEqual(order, ['render:1'])
  assert.equal(host.replaceCount, initialReplaceCount)
  assert.deepEqual(host.children, [node])
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0], { ctx: { selected: ['x'] }, event: second })
  registry.update(host as any, { selected: ['y'] } as any)
  assert.deepEqual(updates[1], { ctx: { selected: ['y'] }, event: second })
})

test('表单实例或视图变化时先卸载旧视图再重新渲染', () => {
  const order: string[] = []
  const registry = createViewRegistry([
    {
      name: 'first.view',
      render(event: any) {
        order.push('render:first:' + event.form?.instanceId)
        return {
          node: { name: 'first', instance: event.form?.instanceId } as unknown as Element,
          dispose() { order.push('dispose:first:' + event.form?.instanceId) },
          update() { order.push('update:first') },
        }
      },
    },
    {
      name: 'second.view',
      render(event: any) {
        order.push('render:second')
        return {
          node: { name: 'second' } as unknown as Element,
          dispose() { order.push('dispose:second') },
          update() { order.push('update:second') },
        }
      },
    },
  ])
  const host = container()
  const event = (view: string, instanceId: string) => ({
    sessionId: 's1', surface: 'surface', target: { view }, form: { instanceId },
  })
  registry.render(host as any, event('first.view', 'i-1'))
  registry.render(host as any, event('first.view', 'i-1'))
  assert.deepEqual(order, ['render:first:i-1', 'update:first'])
  assert.deepEqual(host.children, [{ name: 'first', instance: 'i-1' }])

  registry.render(host as any, event('first.view', 'i-2'))
  assert.deepEqual(order.slice(-2), ['dispose:first:i-1', 'render:first:i-2'])
  assert.deepEqual(host.children, [{ name: 'first', instance: 'i-2' }])

  registry.render(host as any, event('second.view', 'i-2'))
  assert.deepEqual(order.slice(-2), ['dispose:first:i-2', 'render:second'])
  assert.deepEqual(host.children, [{ name: 'second' }])

  registry.clear(host as any)
  assert.deepEqual(order.slice(-1), ['dispose:second'])
  assert.deepEqual(host.children, [])
  registry.render(host as any, event('second.view', 'i-2'))
  assert.equal(order.at(-1), 'render:second')
})

test('DOM 视图刷新沿用同一事件，并在声明选中时支持 update', () => {
  const rendered: Array<{ event: any, ctx: any }> = []
  const registry = createViewRegistry([{
    name: 'dom.view',
    render(event: any, ctx: any) {
      rendered.push({ event, ctx })
      return { tag: 'dom', marker: event.marker, selected: ctx?.selected ?? [] } as unknown as Element
    },
  }])
  const host = container()
  const event = {
    sessionId: 's1', surface: 'dom.surface', target: { view: 'dom.view' },
    surfaceSpec: { selection: { noun: '项', max: 2 } }, marker: 1,
  }
  registry.render(host as any, event, { selected: ['a'] } as any)
  assert.deepEqual(host.children, [{ tag: 'dom', marker: 1, selected: ['a'] }])
  assert.equal(rendered.length, 1)
  registry.update(host as any, { selected: ['b'] } as any)
  assert.deepEqual(host.children, [{ tag: 'dom', marker: 1, selected: ['b'] }])
  assert.equal(rendered.length, 2)
  assert.equal(rendered[1].event, event)
  const next = { ...event, target: { view: 'dom.view' }, marker: 2 }
  registry.render(host as any, next, { selected: ['c'] } as any)
  assert.equal(rendered.at(-1)?.event, next)
  assert.deepEqual(host.children, [{ tag: 'dom', marker: 2, selected: ['c'] }])
})

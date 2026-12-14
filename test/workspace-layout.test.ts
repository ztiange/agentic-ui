import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveWorkspaceLayout } from '../workspace/dsh/src/client/layout.ts'

test('工作台默认使用生产布局，不展示演示和诊断控件', () => {
  const layout = resolveWorkspaceLayout('?agentic=1')
  assert.equal(layout.name, 'production')
  assert.equal(layout.defaultMode, 'visual')
  assert.equal(layout.showModeSwitch, false)
  assert.equal(layout.showTasks, false)
  assert.equal(layout.showProtocolSummary, false)
  assert.equal(layout.showDiagnostics, false)
  assert.equal(layout.showSelectionHint, true)
})

test('工作台可通过 layout=debug 打开完整调试布局', () => {
  const layout = resolveWorkspaceLayout('?agentic=1&layout=debug')
  assert.equal(layout.name, 'debug')
  assert.equal(layout.showModeSwitch, true)
  assert.equal(layout.showTasks, true)
  assert.equal(layout.showProtocolSummary, true)
  assert.equal(layout.showStandaloneLink, true)
  assert.equal(layout.showDiagnostics, true)
})

test('未知布局回落到生产布局', () => {
  assert.equal(resolveWorkspaceLayout('?layout=staging').name, 'production')
  assert.equal(resolveWorkspaceLayout('?layout=toString').name, 'production')
})

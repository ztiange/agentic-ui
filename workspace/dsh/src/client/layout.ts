/**
 * 工作台壳的布局预设。
 *
 * 业务视图仍由 `views.tsx` 注册；这里只决定壳里哪些控件可见、默认进入哪种会话、
 * 以及左栏宽度。生产布局默认不展示演示和诊断内容，调试布局保留完整信息。
 */

export type WorkspaceSessionMode = 'visual' | 'text'
export type WorkspaceLayoutName = 'production' | 'debug'

export interface WorkspaceLayout {
  name: WorkspaceLayoutName
  defaultMode: WorkspaceSessionMode
  leftWidth: number
  showModeSwitch: boolean
  showTasks: boolean
  showProtocolSummary: boolean
  showSelectionHint: boolean
  showStandaloneLink: boolean
  showDiagnostics: boolean
}

export const WORKSPACE_LAYOUTS: Record<WorkspaceLayoutName, WorkspaceLayout> = {
  production: {
    name: 'production',
    defaultMode: 'visual',
    leftWidth: 360,
    showModeSwitch: false,
    showTasks: false,
    showProtocolSummary: false,
    showSelectionHint: true,
    showStandaloneLink: false,
    showDiagnostics: false,
  },
  debug: {
    name: 'debug',
    defaultMode: 'visual',
    leftWidth: 360,
    showModeSwitch: true,
    showTasks: true,
    showProtocolSummary: true,
    showSelectionHint: true,
    showStandaloneLink: true,
    showDiagnostics: true,
  },
}

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayoutName = 'production'

/** `?layout=debug` 选择调试布局；缺省或未知值回落到生产布局。 */
export function resolveWorkspaceLayout(search: string): WorkspaceLayout {
  const requested = new URLSearchParams(search).get('layout')
  return requested !== null && Object.hasOwn(WORKSPACE_LAYOUTS, requested)
    ? WORKSPACE_LAYOUTS[requested as WorkspaceLayoutName]
    : WORKSPACE_LAYOUTS[DEFAULT_WORKSPACE_LAYOUT]
}

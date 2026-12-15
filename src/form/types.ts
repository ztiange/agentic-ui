/** Shared browser/server contracts for agentic form collaboration. */
export type JSONPrimitive = string | number | boolean | null
export type JSONValue = JSONPrimitive | JSONObject | JSONValue[]
export type JSONObject = { [key: string]: JSONValue }
export type Path = string

export type FormDescriptor = {
  id: string
  title: string
  schema: JSONObject
  readable: Path[]
  suggestible: Path[]
  dependencies?: Record<Path, Path[]>
}

export type PatchOp =
  | { op: 'add' | 'replace', path: Path, value: JSONValue }
  | { op: 'remove', path: Path }
export type FormChanges = JSONObject | PatchOp[]

export type Issue = { path?: Path, message: string }
export type ValidationResult =
  | { valid: true, effects?: PatchOp[] }
  | { valid: false, issues: Issue[] }

export type ExpectedValue =
  | { path: Path, exists: true, value: JSONValue }
  | { path: Path, exists: false }

export type ApplyRequest = {
  bindingId: string
  requestId: string
  changes: FormChanges
  expected: ExpectedValue[]
}

export type ApplyResult =
  | { state: 'applied', paths: Path[] }
  | { state: 'unchanged' }
  | { state: 'conflict', paths: Path[] }
  | { state: 'stale' }
  | { state: 'rejected', issues: Issue[] }

export interface AgenticFormAdapter {
  describe(): FormDescriptor
  getValues(): Promise<JSONObject>
  validate(changes: FormChanges): Promise<ValidationResult>
  applyChanges(request: ApplyRequest): Promise<ApplyResult>
}

export type FormEvent = { bindingId: string } & (
  | { type: 'ready' | 'reset' | 'dispose' }
  | { type: 'change', paths: Path[], source: 'user' | 'proposal' | 'form' }
  | { type: 'focus', path: Path | null }
  | { type: 'selection', path: Path, text: string }
  | { type: 'validation', issues: Issue[] }
  | { type: 'submitted', actionId: string }
)

export type FormSubscribe = (listener: (event: FormEvent) => void) => () => void

export interface FormRegistration {
  descriptor: FormDescriptor
  adapter: AgenticFormAdapter
  subscribe?: FormSubscribe
}

export interface FormMountContext {
  /** Stable identity of the mounted form instance. */
  readonly instanceId: string
  readonly bindingId?: string
  readonly connectionId?: string
  /** Register the current form adapter; returns a disposer. */
  register(registration: FormRegistration): () => void
  /** Host bridge for user-confirmed form collaboration operations. */
  request?: (
    operation: 'capture' | 'reference' | 'apply' | 'dismiss',
    body?: Record<string, unknown>,
  ) => Promise<Record<string, any>>
}

export const FORM_EDITING_VERSION = 1

export const FORM_TOOLS = Object.freeze({
  getValues: 'form_get_values',
  propose: 'form_propose',
})

export type ProposalState = 'ready' | 'conflict' | 'satisfied' | 'blocked'

export interface ProposalItem {
  path: Path
  original: ExpectedValue
  current: ExpectedValue
  proposed: ExpectedValue
  state: ProposalState
  reason?: string
}

export interface FormProposalView {
  proposalId: string
  bindingId: string
  changes: PatchOp[]
  paths: Path[]
  items: ProposalItem[]
  conflicts: Path[]
  createdAt: number
  reviewId?: string
}

export interface FormEditSupport {
  supported: true
  instanceId: string
  ready: boolean
  bindingId?: string
  descriptor?: FormDescriptor
  proposal?: FormProposalView
  initialValues?: JSONObject
  message?: string
}

export type FormState = {
  canDiscard: boolean
  generation: number
  draftVersion: number
  draft: Record<string, unknown>
  proposal?: { proposalId: string, payload: Record<string, unknown> }
  writable: string[]
  actions: Array<{
    actionId: string
    label: string
    writable: readonly string[]
    requiresConfirmation?: boolean
  }>
  instanceId?: string
  editing?: FormEditingState
}

export interface FormEditingState {
  supported: boolean
  instanceId: string
  ready: boolean
  bindingId?: string
  descriptor?: FormDescriptor
  proposal?: FormProposalView
  initialValues?: JSONObject
  message?: string
}

export interface ProposalResult {
  state: 'proposed' | 'conflict' | 'stale' | 'rejected'
  proposalId?: string
  reason?: string
  issues?: Issue[]
}

import { defineApplication, defineCapability, defineTool, object } from '@agentic-ui/sdk'
import { detail, note } from './schema.ts'

export default function createApplication() {
  const open = defineTool({
    id: 'followup_open',
    description: '打开工单回访记录。用户要求填写回访备注时，用 draft.note 提出建议。',
    resolver: {
      input: object({}), output: detail,
      resolve: () => ({ data: { ticket: 'F-1001', title: '确认更正后的发票已送达' } }),
    },
    surface: {
      kind: 'form', id: 'followup.detail', title: '工单回访',
      rendererId: 'followup.editor', dataSchema: detail,
      fields: note, agentFields: ['note'], actions: [],
    },
    toAgent: ({ ticket, title }) => ({ ticket, title }),
  })
  return defineApplication({
    id: 'aftercare', name: '工单回访',
    capabilities: [defineCapability({ id: 'followup', tools: [open] })],
  })
}

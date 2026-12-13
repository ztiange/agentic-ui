import { defineRenderer } from '../../src/client.ts'
import { greeting } from './schema.ts'

export default defineRenderer({
  id: 'hello',
  schema: greeting,
  examples: [
    { surfaceId: 'hello.world', say: '打开 Hello World', args: {} },
    { surfaceId: 'hello.person', say: '跟张三打个招呼', args: { name: '张三' } },
  ],
  component({ data, surface, sessionId }) {
    return (
      <div className="agentic-greeting" style={{
        display: 'grid', gap: 6, padding: '18px 16px', border: '1px solid #bfe3d2',
        borderRadius: 10, color: '#163d34', background: '#fafdfb', overflowWrap: 'anywhere',
      }}>
        <strong style={{ fontSize: 22, lineHeight: 1.3 }}>{data.message}</strong>
        <span style={{ fontSize: 11, color: '#596872' }}>
          {surface} · 会话 {sessionId.slice(0, 8)} · 第 {data.opens} 次打开 · {new Date(data.at).toLocaleTimeString('zh-CN')}
        </span>
      </div>
    )
  },
})

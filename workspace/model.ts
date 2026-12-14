/**
 * 开发页的真实模型接入：系统提示词由调用方提供（来自应用的回答扩展），本模块只负责调模型。
 *
 * 密钥只留在服务端：环境变量 DEEPSEEK_API_KEY 优先，其次读 DSH 的凭据文件
 * （~/.dsh/.credentials.yaml 的 refs 段）。浏览器只拿到生成好的程序，拿不到密钥。
 * 没有密钥时 configured=false，调用方自行退回模拟。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const BASE_URL = process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com'
const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-chat'

export function modelConfigured(): boolean {
  return apiKey() !== undefined
}

function apiKey(): string | undefined {
  const fromEnv = process.env.DEEPSEEK_API_KEY?.trim()
  if (fromEnv) return fromEnv
  try {
    const text = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const refs = /^refs:\n((?:[ \t]+[^\n]*\n)*)/m.exec(text)?.[1] ?? ''
    const value = /^[ \t]+DEEPSEEK_API_KEY:[ \t]*(\S+)[ \t]*$/m.exec(refs)?.[1]
    return value?.replace(/^["']|["']$/g, '')
  } catch {
    return undefined
  }
}

export interface GeneratedCard {
  program: string
  model: string
  usage?: { prompt_tokens?: number, completion_tokens?: number }
}

/** 自然语言 → 程序文本。输出不合法时抛错，由调用方退回模拟。 */
export async function generateCardProgram(question: string, systemPrompt: string): Promise<GeneratedCard> {
  const key = apiKey()
  if (!key) throw new Error('未配置模型密钥（DEEPSEEK_API_KEY）')
  const response = await fetch(BASE_URL + '/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: question },
      ],
      temperature: 0,
      max_tokens: 2048,
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) {
    throw new Error(`模型接口返回 ${response.status}`)
  }
  const data = await response.json() as {
    choices?: Array<{ message?: { content?: string } }>
    usage?: { prompt_tokens?: number, completion_tokens?: number }
  }
  const content = data.choices?.[0]?.message?.content
  if (typeof content !== 'string' || content.trim() === '') throw new Error('模型没有返回内容')
  return { program: extractProgram(content), model: MODEL, usage: data.usage }
}

/** 剥掉可能的 markdown 围栏，只保留程序本体。 */
export function extractProgram(content: string): string {
  const fenced = /```[a-zA-Z-]*\n([\s\S]*?)```/.exec(content)
  return (fenced ? fenced[1] : content).trim()
}

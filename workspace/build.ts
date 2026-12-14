/** 构建期只从启用清单派生浏览器入口，禁止把服务端的 capability.ts 打进客户端。 */
import { build, type BuildOptions } from 'esbuild'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { validateRenderers } from '../src/renderer-check.ts'
import type { AnswerRenderer, Renderer } from '../src/client.ts'
import { collectApplications } from '../src/runtime/catalog.ts'
import { isOpenUIConversation, type Tool } from '../src/application.ts'
import { loadApplications } from './catalog.ts'

const here = new URL('./', import.meta.url)

export async function browserBundle(options: BuildOptions) {
  const { outputFiles, metafile } = await build({
    bundle: true, platform: 'browser', jsx: 'automatic', target: 'es2022', charset: 'utf8',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.css': 'text' },
    // 链接其他工程时也只使用宿主的 React 实例。DSH 由模块加载器提供 React。
    alias: options.external ? undefined : { react: dirname(createRequire(import.meta.url).resolve('react/package.json')) },
    ...options, write: false, metafile: true,
  })
  for (const path of Object.keys(metafile.inputs)) {
    if (/(^|\/)capabilities\/[^/]+\/(?!client(?:\/|\.tsx?$)|schema\.ts$|.*\.tsx$|.*\.client\.ts$|view\.mjs$)/.test(path) ||
        /(^|\/)src\/((index|runtime|http|application|invariants)\.ts$|task-driver\.ts|runtime\/)/.test(path) ||
        /(^|\/)workspace\/(run|compose|catalog|build|tasks|mock-tickets|model)\.ts$/.test(path)) {
      throw new Error(`浏览器禁止引入服务端模块 ${path}`)
    }
  }
  for (const output of Object.values(metafile.outputs)) {
    for (const dependency of output.imports) {
      if (dependency.external && !['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'].includes(dependency.path)) {
        throw new Error(`不支持的外部依赖 ${dependency.path}`)
      }
    }
  }
  return outputFiles[0].text
}

export async function generateRegistry(workspace = here) {
  const createApplications = await loadApplications(workspace)
  const applications = createApplications(() => ({ root: fileURLToPath(new URL('../', workspace)) }))
  const catalog = collectApplications(applications)
  const imports: string[] = []
  const entries: string[] = []
  const answerGroups: string[] = []
  const declarations: string[] = []
  let needsOpenUIAnswer = false
  for (const app of applications) {
    const name = createApplications.packages.get(app)
    if (name) {
      const symbol = 'application' + imports.length
      imports.push(`import ${symbol} from '${name}/renderers'`)
      declarations.push(`declare module '${name}/renderers' {
  const groups: Record<string, import('../../src/client.ts').Renderer[]>
  export default groups
}`)
      for (const { id } of app.capabilities) {
        entries.push(`  '${id}': ${symbol}['${id}'] ?? [],`)
      }
      for (const capability of app.capabilities) {
        const packageAnswers = capability.tools.filter(tool => isOpenUIConversation(tool.surface)).map(tool => answerExpression(tool))
        if (packageAnswers.length) {
          needsOpenUIAnswer = true
          answerGroups.push(`  '${capability.id}': [${packageAnswers.join(', ')}],`)
        }
      }
      continue
    }
    for (const { id, tools } of app.capabilities) {
      const hasAnswers = tools.some(tool => tool.answer && !isOpenUIConversation(tool.surface))
      const typed = [...catalog.renderers.get(id)!.keys()]
      const openUI = tools.filter(tool => isOpenUIConversation(tool.surface)).map(tool => answerExpression(tool))
      if (!typed.length && !hasAnswers && !openUI.length) continue
      const dir = `../capabilities/${id}`
      const candidates = typed.length || hasAnswers
        ? ['client.tsx', 'client.ts'].filter(file => existsSync(new URL(`${dir}/${file}`, workspace)))
        : []
      if ((typed.length || hasAnswers) && !candidates.length) {
        throw new Error(`能力 ${id} 缺少视图 ${typed.join(', ') || 'answer'} 的客户端入口 client.tsx 或 client.ts`)
      }
      if (candidates.length > 1) throw new Error(`能力 ${id} 存在两个客户端入口`)
      const symbol = 'capability' + imports.length
      const entry = candidates.length ? `'../${dir}/${candidates[0]}'` : ''
      if (typed.length) {
        imports.push(`import ${symbol} from ${entry}`)
        entries.push(`  '${id}': [${symbol}].flat(),`)
      }
      const answers = [...openUI]
      if (hasAnswers) {
        imports.push(`import { answers as ${symbol}Answers } from ${entry}`)
        answers.push(`${symbol}Answers`)
      }
      if (answers.length) {
        if (openUI.length) needsOpenUIAnswer = true
        answerGroups.push(`  '${id}': [${answers.join(', ')}].flat(),`)
      }
    }
  }
  const source = [
    '/// <reference path="./packages.d.ts" />',
    "import type { AnswerRenderer, Renderer } from '../../src/client.ts'",
    ...(needsOpenUIAnswer ? [
      `import { createOpenUIAnswer } from ${JSON.stringify(fileURLToPath(new URL('../src/openui/answer.tsx', here)))}`,
    ] : []),
    ...imports,
    'export const groups: Record<string, Renderer[]> = {', ...entries, '}',
    'export const renderers = Object.values(groups).flat()',
    'export const answerGroups: Record<string, AnswerRenderer[]> = {', ...answerGroups, '}',
    'export const answers = Object.values(answerGroups).flat()',
  ].join('\n') + '\n'

  // 执行客户端声明来比对两端契约，不挂载组件，也不执行 resolver。
  const directory = new URL('build/', workspace)
  await mkdir(directory, { recursive: true })
  const code = await browserBundle({
    stdin: { contents: source, loader: 'ts', resolveDir: fileURLToPath(directory) }, format: 'esm',
    // 契约校验只需要回答视图的形状；真实 OpenUI 组件包含浏览器专属初始化，
    // 不应在 Node 的 import(data:) 阶段执行。
    plugins: [{
      name: 'registry-openui-answer-stub',
      setup(build) {
        build.onResolve({ filter: /(?:^|\/)src\/openui\/answer\.tsx$/ }, () => ({ path: 'openui-answer', namespace: 'registry' }))
        build.onLoad({ filter: /.*/, namespace: 'registry' }, () => ({
          loader: 'js',
          contents: `export function createOpenUIAnswer(o) {
            return { tool: o.tool, demo: o.demo, programOf() { return null }, mount() { return () => {} } }
          }`,
        }))
      },
    }],
  })
  const { groups, answerGroups: byCapability, answers }: {
    groups: Record<string, Renderer[]>, answerGroups: Record<string, AnswerRenderer[]>, answers: AnswerRenderer[]
  } =
    await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  validateRenderers(applications, groups, catalog, byCapability)
  await writeFile(new URL('packages.d.ts', directory), declarations.join('\n'))
  await writeFile(new URL('registry.ts', directory), source)
  return { applications, groups, answers }

  function answerExpression(tool: Tool) {
    const surface = tool.surface!
    return `createOpenUIAnswer(${JSON.stringify({
      tool: tool.id,
      surface: surface.id,
      demo: tool.answer?.demo,
      rowLinks: surface.rowLinks?.map(link => ({ id: link.id, targetTool: link.targetTool })) ?? [],
      filters: surface.filters,
    })})`
  }
}

export async function buildWorkspace() {
  const registry = await generateRegistry()
  const code = await browserBundle({
    entryPoints: [fileURLToPath(new URL('render/mount.ts', here))],
    format: 'esm', minify: true,
  })
  await writeFile(new URL('build/views.js', here), code)
  return registry
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await buildWorkspace()
}

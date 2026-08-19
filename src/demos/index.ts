/**
 * Demo 业务逻辑（供 CLI 脚本与 Web API 共用）
 */

import { createDWAgent, type DWAgent, type AgentResult } from '../agent.js'
import { TavilySearch } from '../tools/tavily-search.js'

export type ProgressFn = (event: { stage: string; message: string; data?: unknown }) => void

const defaultSandbox = {
  workspacePath: process.cwd(),
  outputDir: 'output' as const,
  verbose: true,
}

/** Demo1：基础 Skill 调用（诗词笑话） */
export async function runBasicDemo(options?: {
  poems?: string[]
  onProgress?: ProgressFn
}): Promise<{ results: Array<{ poem: string; content: string }> }> {
  const poems = options?.poems ?? [
    '飞流直下三千尺，疑是银河落九天',
    '举头望明月，低头思故乡',
  ]
  const onProgress = options?.onProgress

  onProgress?.({ stage: 'init', message: '初始化基础版 Agent...' })

  const agent = await createDWAgent({
    name: '十三 OpenCodex (DeepSeek) - 基础版',
    skillsDir: '.dw/skills',
    sandbox: defaultSandbox,
    hitl: { enabled: false },
    systemPrompt: '你是一个有趣的 AI 助手，擅长处理古诗词和技术问题。',
  })

  onProgress?.({
    stage: 'skills',
    message: `已加载 ${agent.getSkills().length} 个 Skill`,
    data: agent.getSkills().map(s => s.name),
  })

  const results: Array<{ poem: string; content: string }> = []

  for (const poem of poems) {
    onProgress?.({ stage: 'invoke', message: `处理：${poem}` })
    const result = await agent.invoke(poem)
    results.push({ poem, content: result.content })
    onProgress?.({ stage: 'done_item', message: `完成：${poem}`, data: { poem } })
  }

  return { results }
}

/** Demo2：搜索 + 写文件 */
export async function runSearchDemo(options?: {
  query?: string
  onProgress?: ProgressFn
}): Promise<{ query: string; content: string; filesWritten: string[]; searchCount: number }> {
  const query = options?.query ?? 'LangChain Deep Agent 快速入门教程 2026'
  const onProgress = options?.onProgress

  if (!process.env.TAVILY_API_KEY) {
    throw new Error('缺少 TAVILY_API_KEY，请在 .env 中配置')
  }

  onProgress?.({ stage: 'init', message: '初始化搜索版 Agent...' })

  const search = new TavilySearch(process.env.TAVILY_API_KEY)
  const agent = await createDWAgent({
    name: '智能体 OpenCodex (DeepSeek) - 搜索版',
    skillsDir: '.dw/skills',
    sandbox: defaultSandbox,
    hitl: { enabled: false },
    systemPrompt: `
你是一个具备网络搜索能力的 AI 助手，由 DeepSeek 驱动。
需要写文件时请用：
\`\`\`filename:文件名.md
内容
\`\`\`
`,
  })

  onProgress?.({ stage: 'search', message: `搜索：${query}` })
  const searchResults = await search.search(query)
  onProgress?.({
    stage: 'search_done',
    message: `获取到 ${searchResults.length} 条结果`,
    data: { count: searchResults.length },
  })

  const userMessage = `
请根据以下搜索结果，总结 LangChain Deep Agent 的核心概念和快速入门步骤，
输出一份清晰的中文学习笔记，并保存到文件 deep-agent-notes.md。

搜索结果：
${searchResults.map((r, i) => `[${i + 1}] ${r.title}\n来源：${r.url}\n摘要：${r.content}`).join('\n---\n')}

要求：
1. 用简洁的中文总结
2. 包含核心概念解释
3. 包含快速入门步骤
4. 写入文件 deep-agent-notes.md
`

  onProgress?.({ stage: 'invoke', message: '正在总结并写文件...' })
  const result = await agent.invoke(userMessage)

  let filesWritten = result.filesWritten
  if (filesWritten.length === 0) {
    const sandbox = agent.getSandbox()
    if (sandbox) {
      sandbox.writeFile('deep-agent-notes.md', result.content)
      filesWritten = ['deep-agent-notes.md']
      onProgress?.({ stage: 'file', message: '已手动保存到 output/deep-agent-notes.md' })
    }
  }

  return {
    query,
    content: result.content,
    filesWritten,
    searchCount: searchResults.length,
  }
}

async function researcherAgent(topic: string, search: TavilySearch, onProgress?: ProgressFn): Promise<string> {
  onProgress?.({ stage: 'research', message: `搜索：${topic}` })
  const results = await search.search(topic, 3)
  const summary = results.map((r, i) => `[${i + 1}] ${r.title}\n${r.content}`).join('\n\n')
  onProgress?.({ stage: 'research_done', message: `完成搜索：${topic}`, data: { count: results.length } })
  return summary
}

async function analystAgent(agent: DWAgent, rawData: string, aspect: string, onProgress?: ProgressFn): Promise<string> {
  onProgress?.({ stage: 'analyze', message: `分析：${aspect}` })
  const result = await agent.invoke(`
请分析以下资料，提取关于「${aspect}」的核心观点，用简洁的要点形式输出（3-5点）：

${rawData}

输出格式：
## ${aspect}
- 要点1
- 要点2
- 要点3
`)
  onProgress?.({ stage: 'analyze_done', message: `分析完成：${aspect}` })
  return result.content
}

async function writerAgent(
  agent: DWAgent,
  sections: Record<string, string>,
  title: string,
  onProgress?: ProgressFn
): Promise<AgentResult> {
  onProgress?.({ stage: 'write', message: `整合文档：${title}` })
  const sectionsText = Object.entries(sections)
    .map(([key, value]) => `### ${key}\n${value}`)
    .join('\n\n')

  const result = await agent.invoke(`
请将以下各部分内容整合成一份完整、专业的技术调研报告。

报告标题：${title}

各部分内容：
${sectionsText}

要求：
1. 输出完整 Markdown 格式
2. 包含摘要、正文、结论三部分
3. 语言专业简洁
4. 将完整报告写入文件：
\`\`\`filename:tech-research-report.md
（完整报告内容）
\`\`\`
`)
  onProgress?.({ stage: 'write_done', message: '文档整合完成' })
  return result
}

/** Demo3：多智能体协作 */
export async function runMultiAgentDemo(options?: {
  reportTitle?: string
  onProgress?: ProgressFn
}): Promise<{
  reportTitle: string
  files: string[]
  preview: string | null
  usedSearch: boolean
}> {
  const reportTitle = options?.reportTitle ?? '2026年前端 AI 智能体开发技术调研报告'
  const onProgress = options?.onProgress
  const usedSearch = Boolean(process.env.TAVILY_API_KEY)

  if (!usedSearch) {
    onProgress?.({ stage: 'warn', message: '未配置 TAVILY_API_KEY，将使用内置知识运行' })
  }

  onProgress?.({ stage: 'init', message: '初始化主智能体...' })

  const mainAgent = await createDWAgent({
    name: '智能体 OpenCodex (DeepSeek) - 多智能体协作版',
    skillsDir: '.dw/skills',
    sandbox: defaultSandbox,
    hitl: { enabled: false },
  })

  const search = usedSearch ? new TavilySearch(process.env.TAVILY_API_KEY!) : null

  onProgress?.({
    stage: 'plan',
    message: `Planning：${reportTitle}`,
    data: {
      steps: ['Researcher 并行搜索', 'Analyst 并行分析', 'Writer 整合报告'],
    },
  })

  // Step 1：并行搜索
  onProgress?.({ stage: 'step1', message: 'Step 1：并行搜索阶段' })

  let frameworkData = 'LangChain 是基础框架，LangGraph 做状态编排，Deep Agent 做通用智能体开箱即用'
  let scenarioData = '前端工程师做 AI 应用有天然优势：TypeScript 支持好，UI 能力强，工程化熟练'

  if (search) {
    ;[frameworkData, scenarioData] = await Promise.all([
      researcherAgent('LangChain LangGraph Deep Agent 框架对比 2025', search, onProgress),
      researcherAgent('前端工程师 AI 应用开发 TypeScript 智能体 2025', search, onProgress),
    ])
  }

  // Step 2：并行分析
  onProgress?.({ stage: 'step2', message: 'Step 2：并行分析阶段' })

  const analystAgentInstance = await createDWAgent({
    name: '分析师智能体 (DeepSeek)',
    skillsDir: '.dw/skills',
    sandbox: { workspacePath: process.cwd(), outputDir: 'output', verbose: false },
    hitl: { enabled: false },
  })

  const [frameworkAnalysis, scenarioAnalysis] = await Promise.all([
    analystAgent(mainAgent, frameworkData, '框架选型与对比', onProgress),
    analystAgent(analystAgentInstance, scenarioData, '前端工程师的 AI 发展机遇', onProgress),
  ])

  // Step 3：整合报告
  onProgress?.({ stage: 'step3', message: 'Step 3：整合输出报告' })

  await writerAgent(
    mainAgent,
    {
      '框架选型与对比': frameworkAnalysis,
      '前端工程师的 AI 发展机遇': scenarioAnalysis,
    },
    reportTitle,
    onProgress
  )

  const sandbox = mainAgent.getSandbox()
  const files = sandbox?.listFiles() ?? []
  const report = sandbox?.readFile('tech-research-report.md') ?? null

  onProgress?.({
    stage: 'complete',
    message: '多智能体协作完成',
    data: { files },
  })

  return {
    reportTitle,
    files,
    preview: report ? report.slice(0, 800) : null,
    usedSearch,
  }
}

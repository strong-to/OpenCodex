/**
 * DW Agent 核心模块
 * 基于 DeepSeek API 实现通用型智能体
 * DeepSeek 兼容 OpenAI 接口，直接用 openai SDK 接入
 * 集成：Skill 加载、沙箱管理、HITL 机制、流式输出
 */

import OpenAI from 'openai'
import path from 'path'
import { loadSkills, buildSkillsPrompt, type Skill } from './skill-loader.js'
import { createSandbox, type SandboxConfig, type SandboxContext } from './sandbox.js'
import { hitlCheckpoint, hitlFileWriteConfirm, type HitlConfig } from './hitl.js'
import { enrichWeatherContext } from './tools/weather.js'
import { enrichTravelContext } from './tools/travel.js'

export interface AgentConfig {
  /** 智能体名称 */
  name: string
  /** DeepSeek 模型，默认 deepseek-chat（即 DeepSeek-V3） */
  model?: string
  /** DeepSeek API Key */
  apiKey?: string
  /** 温度参数，0-1，默认 0.7 */
  temperature?: number
  /** Skill 目录路径 */
  skillsDir?: string
  /** 沙箱配置 */
  sandbox?: SandboxConfig
  /** HITL 配置 */
  hitl?: HitlConfig
  /** 系统提示词（追加到默认提示词之后） */
  systemPrompt?: string
  /** 最大 Token 数，默认 4096 */
  maxTokens?: number
}

export interface AgentMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatImage {
  mime: string
  data: string
  name?: string
}

const VISION_MODEL = process.env.DEEPSEEK_VISION_MODEL || 'deepseek-v4-flash-vision-exp'

export interface AgentResult {
  content: string
  messages: AgentMessage[]
  filesWritten: string[]
}

export class DWAgent {
  private client: OpenAI
  private config: Required<AgentConfig>
  private skills: Skill[] = []
  private sandbox: SandboxContext | null = null
  private conversationHistory: AgentMessage[] = []

  constructor(config: AgentConfig) {
    this.config = {
      name: config.name,
      // DeepSeek 两个主力模型：
      //   deepseek-chat     → DeepSeek-V3，速度快，价格低，日常任务首选
      //   deepseek-reasoner → DeepSeek-R1，带思维链，适合复杂推理
      model: config.model ?? (process.env.DEEPSEEK_MODEL || 'deepseek-chat'),
      apiKey: config.apiKey ?? process.env.DEEPSEEK_API_KEY ?? '',
      temperature: config.temperature ?? Number(process.env.DEEPSEEK_TEMPERATURE ?? 0.7),
      skillsDir: config.skillsDir ?? '.dw/skills',
      sandbox: config.sandbox ?? { workspacePath: process.cwd(), outputDir: 'output', verbose: true },
      hitl: config.hitl ?? { enabled: true, autoApprove: false },
      systemPrompt: config.systemPrompt ?? '',
      maxTokens: config.maxTokens ?? 4096,
    }

    if (!this.config.apiKey) {
      throw new Error('缺少 DEEPSEEK_API_KEY，请在 .env 文件中配置')
    }

    // DeepSeek 兼容 OpenAI 接口，只需替换 baseURL
    this.client = new OpenAI({
      apiKey: this.config.apiKey,
      baseURL: 'https://api.deepseek.com/v1',
    })
  }

  /**
   * 初始化智能体
   * 加载 Skill 文件，初始化沙箱
   */
  async init(): Promise<void> {
    console.log(`\n${'='.repeat(50)}`)
    console.log(` ${this.config.name} 启动中...`)
    console.log(`${'='.repeat(50)}`)

    // 1. 加载 Skill 文件
    console.log('\n [Agent] 正在加载 Skill 文件...')
    this.skills = loadSkills(this.config.skillsDir)
    console.log(`[Agent] 共加载 ${this.skills.length} 个 Skill`)

    // 2. 初始化沙箱
    console.log('\n [Agent] 正在初始化沙箱...')
    this.sandbox = createSandbox(this.config.sandbox)

    // 3. 初始化完成
    console.log(`\n✅ [Agent] 初始化完成，模型：${this.config.model}`)
    console.log(`${'='.repeat(50)}\n`)
  }

  /**
   * 构建完整的 System Prompt
   */
  private buildSystemPrompt(): string {
    const skillsSection = buildSkillsPrompt(this.skills)
    const sandboxSection = this.sandbox
      ? `\n## 工作区信息\n当前工作区路径：${this.sandbox.outputPath}\n所有文件操作都写入此目录。`
      : ''

    return `你是 ${this.config.name}，一个基于 DeepSeek 的通用型 AI 智能体。

## 核心能力
- 理解用户的自然语言目标，自动规划执行步骤
- 调用相应的 Skill 技能处理专项任务
- 将结果写入本地文件系统
- 对高风险操作会提示用户确认
${skillsSection}
${sandboxSection}

## 行为准则
- 每次回复都要说明你正在做什么（Planning → 执行 → 输出）
- 需要写文件时，使用以下格式：
\`\`\`filename:文件名.md
文件内容
\`\`\`
- 如果任务超出能力范围，直接说明
- 用户可能发送截图，请看图里的文字和界面再回答
- 使用中文回复

${this.config.systemPrompt}`
  }

  /**
   * 普通调用（非流式）
   */
  async invoke(userMessage: string): Promise<AgentResult> {
    const approved = await hitlCheckpoint(userMessage, this.config.hitl)
    if (!approved) {
      return { content: '操作已被用户取消。', messages: this.conversationHistory, filesWritten: [] }
    }

    this.conversationHistory.push({ role: 'user', content: userMessage })

    console.log(`\n [Agent] 收到任务：${userMessage.slice(0, 80)}${userMessage.length > 80 ? '...' : ''}`)
    console.log('[Agent] 正在思考...\n')

    const weatherContext = await enrichWeatherContext(userMessage)
    const travelContext = await enrichTravelContext(userMessage)
    const enriched = [weatherContext, travelContext].filter(Boolean).join('\n\n---\n\n') || null
    const apiMessages = this.buildApiMessages(enriched)

    const response = await this.client.chat.completions.create({
      model: this.config.model,
      max_tokens: this.config.maxTokens,
      temperature: this.config.temperature,
      messages: apiMessages,
    })

    const assistantContent = response.choices[0]?.message?.content ?? ''

    this.conversationHistory.push({ role: 'assistant', content: assistantContent })

    const filesWritten = await this.processFileOperations(assistantContent)

    console.log('\n' + '─'.repeat(50))
    console.log(' [Agent] 执行完成')
    if (filesWritten.length > 0) {
      console.log(` [Agent] 写入文件：${filesWritten.join(', ')}`)
    }

    return { content: assistantContent, messages: this.conversationHistory, filesWritten }
  }

  /**
   * 流式调用（边生成边输出）
   * @param onChunk 可选回调，用于 Web SSE 等场景；未提供时仍写 stdout
   */
  async invokeStream(
    userMessage: string,
    onChunk?: (delta: string) => void,
    images: ChatImage[] = []
  ): Promise<AgentResult> {
    const pics = images.slice(0, 4).filter(img => img?.data && img?.mime)
    const historyText = pics.length
      ? `${userMessage}\n[附图 ${pics.length} 张${pics.map(p => (p.name ? `：${p.name}` : '')).join('')}]`
      : userMessage

    const approved = await hitlCheckpoint(userMessage, this.config.hitl)
    if (!approved) {
      return { content: '操作已被用户取消。', messages: this.conversationHistory, filesWritten: [] }
    }

    this.conversationHistory.push({ role: 'user', content: historyText })

    console.log(`\n [Agent] 收到任务：${userMessage.slice(0, 80)}${userMessage.length > 80 ? '...' : ''}`)
    console.log('[Agent] 开始流式输出：\n')
    console.log('─'.repeat(50))

    let fullContent = ''

    const weatherContext = await enrichWeatherContext(userMessage)
    const travelContext = await enrichTravelContext(userMessage)
    const enriched = [weatherContext, travelContext].filter(Boolean).join('\n\n---\n\n') || null
    const apiMessages = this.buildApiMessages(enriched, pics)
    const model = pics.length
      ? this.config.model.toLowerCase().includes('vision')
        ? this.config.model
        : VISION_MODEL
      : this.config.model

    const stream = await this.client.chat.completions.create({
      model,
      max_tokens: this.config.maxTokens,
      temperature: this.config.temperature,
      stream: true,
      messages: apiMessages,
    })

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content ?? ''
      if (delta) {
        if (onChunk) {
          onChunk(delta)
        } else {
          process.stdout.write(delta)
        }
        fullContent += delta
      }
    }

    console.log('\n' + '─'.repeat(50))

    this.conversationHistory.push({ role: 'assistant', content: fullContent })

    const filesWritten = await this.processFileOperations(fullContent)

    console.log('\n✅ [Agent] 流式执行完成')
    if (filesWritten.length > 0) {
      console.log(` [Agent] 写入文件：${filesWritten.join(', ')}`)
    }

    return { content: fullContent, messages: this.conversationHistory, filesWritten }
  }

  /** 组装发给模型的消息；天气查询时用增强上下文替换最后一条 user */
  private buildApiMessages(
    weatherContext: string | null,
    images: ChatImage[] = []
  ): OpenAI.Chat.ChatCompletionMessageParam[] {
    const lastIndex = this.conversationHistory.length - 1
    const history = this.conversationHistory.map((m, index) => {
      const isLastUser = m.role === 'user' && index === lastIndex
      if (isLastUser && images.length) {
        const text = weatherContext || m.content
        return {
          role: 'user' as const,
          content: [
            { type: 'text' as const, text },
            ...images.map(img => ({
              type: 'image_url' as const,
              image_url: {
                url: `data:${img.mime};base64,${img.data}`,
                detail: 'high' as const,
              },
            })),
          ],
        }
      }
      return {
        role: m.role as 'user' | 'assistant',
        content: isLastUser && weatherContext ? weatherContext : m.content,
      }
    })

    return [{ role: 'system', content: this.buildSystemPrompt() }, ...history]
  }

  /** 更新 HITL 配置（Web 注入 confirmFn 时使用） */
  setHitlConfig(hitl: HitlConfig): void {
    this.config.hitl = { ...this.config.hitl, ...hitl }
  }

  getModel(): string {
    return this.config.model
  }

  getName(): string {
    return this.config.name
  }

  /**
   * 解析 AI 回复中的文件写入指令
   * 支持格式：```filename:xxx.md ... ```
   * Web 端默认每次写入都经 HITL 确认，并校验路径落在 output/
   */
  private async processFileOperations(content: string): Promise<string[]> {
    if (!this.sandbox) return []

    const filesWritten: string[] = []
    const fileBlockRegex = /```(?:filename:|file:)([^\n]+)\n([\s\S]*?)```/g
    let match

    while ((match = fileBlockRegex.exec(content)) !== null) {
      const filename = match[1].trim()
      const fileContent = match[2].trim()
      const sandboxPath = `output/${filename}`
      const absolutePath = path.join(this.sandbox.outputPath, filename)
      const pathSafe = this.sandbox.isPathSafe(filename)

      try {
        const approved = await hitlFileWriteConfirm(
          filename,
          fileContent,
          {
            sandboxPath,
            absolutePath,
            outputDir: this.sandbox.outputPath,
            pathSafe,
          },
          this.config.hitl
        )
        if (approved) {
          const writtenPath = this.sandbox.writeFile(filename, fileContent)
          filesWritten.push(filename)
          console.log(`[Agent] ✅ 已写入：${writtenPath}`)
        } else if (!pathSafe) {
          console.warn(`[Agent] ⛔ 路径越界已拦截：${filename}`)
        } else {
          console.log(`[Agent] 写入已取消：${filename}`)
        }
      } catch (err) {
        console.error(`[Agent] ❌ 写入失败 ${filename}:`, err)
      }
    }

    return filesWritten
  }

  /**
   * 手动写文件（在沙箱内）
   */
  writeFile(filename: string, content: string): string {
    if (!this.sandbox) throw new Error('沙箱未初始化')
    return this.sandbox.writeFile(filename, content)
  }

  getSandbox(): SandboxContext | null {
    return this.sandbox
  }

  clearHistory(): void {
    this.conversationHistory = []
    console.log('[Agent] 对话历史已清空')
  }

  /** 恢复对话历史（用于前端会话切换） */
  setHistory(messages: AgentMessage[]): void {
    this.conversationHistory = messages.map(m => ({
      role: m.role,
      content: m.content,
    }))
  }

  getHistory(): AgentMessage[] {
    return [...this.conversationHistory]
  }

  getSkills(): Skill[] {
    return this.skills
  }
}

/**
 * 工厂函数：快速创建并初始化 Agent
 */
export async function createDWAgent(config: AgentConfig): Promise<DWAgent> {
  const agent = new DWAgent(config)
  await agent.init()
  return agent
}

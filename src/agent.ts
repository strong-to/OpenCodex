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
import { SHARED_TOOL_DEFINITIONS } from './core/toolDefs.js'
import { executeNodeTool } from './core/nodeTools.js'
import {
  historyToPlain,
  runAgentLoop,
  type AgentLoopEvent,
} from './core/runAgentLoop.js'
import type { UsageSummary } from './core/usageMeter.js'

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
  usage?: UsageSummary
}

export type { AgentLoopEvent, UsageSummary }

export class DWAgent {
  private client: OpenAI
  private config: Required<AgentConfig>
  private skills: Skill[] = []
  private sandbox: SandboxContext | null = null
  private conversationHistory: AgentMessage[] = []
  private apiHistory: OpenAI.Chat.ChatCompletionMessageParam[] = []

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
      maxTokens: config.maxTokens ?? 8192,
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
    const root = this.sandbox?.workspacePath || process.cwd()
    const sandboxSection = this.sandbox
      ? `\n## 工作区\n根目录：${root}\n生成类文档可写入 output/。改已有代码必须用工具，不要整文件覆盖。`
      : ''

    return `你是 ${this.config.name}，一个基于 DeepSeek 的通用型 AI 智能体。

## 工具（必须使用，不要用 markdown 围栏假装写文件）
- list_files / read_file / grep / apply_patch / write_file / run_command
- 改代码前先 grep 或 read_file；修改已有文件必须 apply_patch（提供唯一的 old_string）
- 只有新建文件才用 write_file
- write_file、apply_patch、run_command 会触发 HITL，用户必须确认
${skillsSection}
${sandboxSection}

## 行为准则
- 先给结论，再给可执行信息
- 写了文件：列出路径和改了什么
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
    this.apiHistory.push({ role: 'user', content: userMessage })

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
    this.apiHistory.push({ role: 'assistant', content: assistantContent })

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
   * 与 VS Code 插件共用同一套工具循环：grep / apply_patch / HITL / 用量统计
   */
  async invokeStream(
    userMessage: string,
    onChunk?: (delta: string) => void,
    images: ChatImage[] = [],
    onEvent?: (event: AgentLoopEvent) => void
  ): Promise<AgentResult> {
    const pics = images.slice(0, 4).filter(img => img?.data && img?.mime)

    const approved = await hitlCheckpoint(userMessage, this.config.hitl)
    if (!approved) {
      return { content: '操作已被用户取消。', messages: this.getHistory(), filesWritten: [] }
    }

    const weatherContext = await enrichWeatherContext(userMessage)
    const travelContext = await enrichTravelContext(userMessage)
    const enriched = [weatherContext, travelContext].filter(Boolean).join('\n\n---\n\n') || null
    const prompt = enriched || userMessage

    const filesWritten: string[] = []
    const root = this.sandbox?.workspacePath || process.cwd()
    const toolCtx = {
      workspaceRoot: root,
      hitl: this.config.hitl,
      filesWritten,
    }

    console.log(`\n [Agent] 收到任务：${userMessage.slice(0, 80)}${userMessage.length > 80 ? '...' : ''}`)
    console.log('[Agent] 开始流式输出：\n')
    console.log('─'.repeat(50))

    const result = await runAgentLoop({
      client: this.client,
      model: this.config.model,
      visionModel: VISION_MODEL,
      temperature: this.config.temperature,
      maxTokens: this.config.maxTokens,
      tools: SHARED_TOOL_DEFINITIONS,
      systemPrompt: this.buildSystemPrompt(),
      history: this.apiHistory,
      userMessage: prompt,
      images: pics,
      executeTool: (name, args) => executeNodeTool(toolCtx, name, args),
      onEvent: event => {
        if (event.type === 'assistant_delta') {
          if (onChunk) onChunk(event.delta)
          else process.stdout.write(event.delta)
        }
        onEvent?.(event)
      },
    })

    this.conversationHistory = historyToPlain(this.apiHistory)

    const extraFiles = await this.processFileOperations(result.content)
    for (const f of extraFiles) {
      if (!filesWritten.includes(f)) filesWritten.push(f)
    }

    console.log('\n' + '─'.repeat(50))
    console.log('\n✅ [Agent] 流式执行完成')
    if (filesWritten.length > 0) {
      console.log(` [Agent] 写入文件：${filesWritten.join(', ')}`)
    }
    if (result.usage) {
      console.log(` [Agent] ${result.usage.label}`)
    }

    return {
      content: result.content,
      messages: this.getHistory(),
      filesWritten,
      usage: result.usage,
    }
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
    this.apiHistory = []
    console.log('[Agent] 对话历史已清空')
  }

  /** 恢复对话历史（用于前端会话切换） */
  setHistory(messages: AgentMessage[]): void {
    this.conversationHistory = messages.map(m => ({
      role: m.role,
      content: m.content,
    }))
    this.apiHistory = this.conversationHistory.map(m => ({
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

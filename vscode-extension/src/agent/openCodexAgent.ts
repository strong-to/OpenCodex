import OpenAI from 'openai'
import * as path from 'path'
import * as vscode from 'vscode'
import { buildSkillsPrompt, loadSkills, type Skill } from './skillLoader'
import { HitlBridge } from './hitlBridge'
import { executeTool, type ToolOutcome } from './tools'
import { DIAGNOSTICS_TOOL, SHARED_TOOL_DEFINITIONS } from '../core/toolDefs'
import { runAgentLoop, type AgentLoopEvent, type ChatImage } from '../core/runAgentLoop'
import type { UsageSummary } from '../core/usageMeter'
import { createChatClient, type NockChatClient } from '../core/createChatClient'

export type { ChatImage }

const VISION_MODEL = 'deepseek-v4-flash-vision-exp'

export type AgentEvent =
  | { type: 'status'; message: string }
  | { type: 'assistant_delta'; delta: string }
  | { type: 'assistant_done'; content: string }
  | { type: 'tool_start'; name: string; args: string }
  | { type: 'tool_result'; name: string; result: string; outcome?: ToolOutcome }
  | { type: 'usage'; usage: UsageSummary }
  | { type: 'error'; message: string }
  /** 达到轮次上限，等待用户点「继续」 */
  | { type: 'paused'; rounds: number; reason: string }

type ChatMessage = OpenAI.Chat.ChatCompletionMessageParam

export class OpenCodexAgent {
  private client: NockChatClient
  private model: string
  private visionModel: string
  private skills: Skill[] = []
  private history: ChatMessage[] = []
  readonly hitl: HitlBridge

  constructor(
    options: {
      apiKey: string
      model: string
      baseUrl: string
      skillsDir: string
      workspaceRoot: string
    },
    hitl: HitlBridge
  ) {
    this.client = createChatClient({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
    })
    this.model = options.model
    this.visionModel = /deepseek/i.test(options.baseUrl + options.model)
      ? VISION_MODEL
      : options.model
    this.hitl = hitl

    const skillsPath = path.isAbsolute(options.skillsDir)
      ? options.skillsDir
      : path.join(options.workspaceRoot, options.skillsDir)
    this.skills = loadSkills(skillsPath)
  }

  getSkillNames(): string[] {
    return this.skills.map(s => s.name)
  }

  clearHistory(): void {
    this.history = []
    this.hitl.clear()
  }

  private systemPrompt(): string {
    const skills = buildSkillsPrompt(this.skills)
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || ''
    return `你是 Nock，一个运行在 VS Code 里的编程智能体。你的回复风格要接近 Cursor：先给结论，再给可执行信息，不要把原始日志甩给用户。

## 工具
- list_files / read_file / grep / apply_patch / write_file / run_command / get_diagnostics
- 改已有文件必须 apply_patch；只有新建才 write_file
- 改代码前先 grep 或 read_file
- write_file、apply_patch、run_command 会触发 HITL：用户必须点「允许」或「跳过」
- 开发服务器会自动在后台运行，工具结果里会带 PID 和地址

## 工作区
根目录：${root}

## 回复规范（必须遵守）
1. **先说结论**，用完整中文句子。
2. **启动了服务**：给出可打开的完整地址。
3. **代码报错**：写出 \`文件路径:行号\` + 错了什么 + 怎么改。
4. **写了文件**：列出改了哪些路径。
5. 用中文。用户可能发送截图，请看图再改。

${skills}`
  }

  async run(
    userMessage: string,
    onEvent: (e: AgentEvent) => void,
    images: ChatImage[] = [],
    options: { resume?: boolean } = {}
  ): Promise<void> {
    let lastOutcome: ToolOutcome | undefined
    const tools = [...SHARED_TOOL_DEFINITIONS, DIAGNOSTICS_TOOL]

    const forward = (event: AgentLoopEvent) => {
      if (event.type === 'tool_result') {
        onEvent({
          type: 'tool_result',
          name: event.name,
          result: event.result,
          outcome: lastOutcome,
        })
        return
      }
      onEvent(event)
    }

    await runAgentLoop({
      client: this.client,
      model: this.model,
      visionModel: this.visionModel,
      temperature: 0.3,
      tools,
      systemPrompt: this.systemPrompt(),
      history: this.history,
      userMessage,
      images,
      resume: options.resume,
      executeTool: async (name, args) => {
        const { text, outcome } = await executeTool(name, args, this.hitl.request)
        lastOutcome = outcome
        return text
      },
      onEvent: forward,
    })
  }
}

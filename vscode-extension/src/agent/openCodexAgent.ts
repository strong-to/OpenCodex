import OpenAI from 'openai'
import * as path from 'path'
import * as vscode from 'vscode'
import { buildSkillsPrompt, loadSkills, type Skill } from './skillLoader'
import { HitlBridge } from './hitlBridge'
import { TOOL_DEFINITIONS, executeTool, lastToolOutcome, type ToolOutcome } from './tools'

export type ChatImage = {
  mime: string
  data: string
  name?: string
}

const VISION_MODEL = 'deepseek-v4-flash-vision-exp'

export type AgentEvent =
  | { type: 'status'; message: string }
  | { type: 'assistant_delta'; delta: string }
  | { type: 'assistant_done'; content: string }
  | { type: 'tool_start'; name: string; args: string }
  | { type: 'tool_result'; name: string; result: string; outcome?: ToolOutcome }
  | { type: 'error'; message: string }

type ChatMessage =
  | OpenAI.Chat.ChatCompletionMessageParam
  | OpenAI.Chat.ChatCompletionToolMessageParam

export class OpenCodexAgent {
  private client: OpenAI
  private model: string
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
    this.client = new OpenAI({
      apiKey: options.apiKey,
      baseURL: options.baseUrl,
    })
    this.model = options.model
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
    return `你是 Nock，一个运行在 VS Code 里的编程智能体（DeepSeek）。你的回复风格要接近 Cursor：先给结论，再给可执行信息，不要把原始日志甩给用户。

## 工具
- list_files / read_file / write_file / run_command / get_diagnostics
- write_file 与 run_command 会触发 Human-in-the-Loop：用户必须点「允许」或「跳过」
- 改文件前先 read_file；启动失败或编译报错后调用 get_diagnostics
- 开发服务器（npm run web / npm run dev / node dist/server.js 等）会自动在后台运行，工具结果里会带 PID 和地址

## 工作区
根目录：${root}

## 回复规范（必须遵守）
每次工具跑完后的最终回复，要让用户立刻知道「结果是什么、下一步点哪里」。

1. **先说结论**，用完整中文句子。不要只贴 stdout。
2. **启动了服务**：必须给出可打开的完整地址，例如 http://localhost:3000 。工具结果里的「打开地址」原样告诉用户，写成可点击的 Markdown 链接。
3. **代码报错**：必须写出 \`文件路径:行号\` + 错了什么 + 怎么改。例如 \`src/server.ts:42\`。调用 get_diagnostics 来核对。
4. **写了文件**：列出改了哪些路径，各做了什么。
5. **命令成功/失败**：写清 exit code，以及用户真正需要看的那一两行。端口占用（EADDRINUSE）要说明「服务可能已经在跑」，并给出已有地址。
6. 若还没完成用户目标，明确说还差哪一步。
7. 用中文。需要强调的路径、URL、命令用 Markdown。
8. 用户可能发送截图（报错、UI、代码）。请看图里的文字和界面，据此定位文件并修改。

${skills}`
  }

  async run(
    userMessage: string,
    onEvent: (e: AgentEvent) => void,
    images: ChatImage[] = []
  ): Promise<void> {
    const pics = images.slice(0, 4)
    const historyText = pics.length
      ? `${userMessage}\n[附图 ${pics.length} 张${pics.map(p => (p.name ? `：${p.name}` : '')).join('')}]`
      : userMessage
    this.history.push({ role: 'user', content: historyText })

    const userContent: OpenAI.Chat.ChatCompletionUserMessageParam['content'] = pics.length
      ? [
          { type: 'text', text: userMessage },
          ...pics.map(img => ({
            type: 'image_url' as const,
            image_url: {
              url: `data:${img.mime};base64,${img.data}`,
              detail: 'high' as const,
            },
          })),
        ]
      : historyText

    const model = pics.length
      ? this.model.toLowerCase().includes('vision')
        ? this.model
        : VISION_MODEL
      : this.model

    const messages: ChatMessage[] = [
      { role: 'system', content: this.systemPrompt() },
      ...this.history.slice(0, -1),
      { role: 'user', content: userContent },
    ]

    const maxRounds = 8
    for (let round = 0; round < maxRounds; round++) {
      onEvent({ type: 'status', message: round === 0 ? '思考中…' : `继续执行（第 ${round + 1} 轮）…` })

      let assistantText = ''
      const toolCalls: Array<{
        id: string
        name: string
        arguments: string
      }> = []

      try {
        const createStream = (useTools: boolean) =>
          this.client.chat.completions.create({
            model,
            messages: messages as OpenAI.Chat.ChatCompletionMessageParam[],
            ...(useTools ? { tools: TOOL_DEFINITIONS } : {}),
            temperature: 0.3,
            stream: true,
          })

        let stream
        try {
          stream = await createStream(true)
        } catch (firstErr) {
          const hint = firstErr instanceof Error ? firstErr.message : String(firstErr)
          if (pics.length && /tool|image|vision/i.test(hint)) {
            stream = await createStream(false)
          } else {
            throw firstErr
          }
        }

        const toolAcc = new Map<number, { id: string; name: string; arguments: string }>()

        for await (const chunk of stream) {
          const choice = chunk.choices[0]
          if (!choice) continue
          const delta = choice.delta
          if (delta?.content) {
            assistantText += delta.content
            onEvent({ type: 'assistant_delta', delta: delta.content })
          }
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0
              const cur = toolAcc.get(idx) || { id: '', name: '', arguments: '' }
              if (tc.id) cur.id = tc.id
              if (tc.function?.name) cur.name = tc.function.name
              if (tc.function?.arguments) cur.arguments += tc.function.arguments
              toolAcc.set(idx, cur)
            }
          }
        }

        for (const item of toolAcc.values()) {
          if (item.id && item.name) toolCalls.push(item)
        }
      } catch (err) {
        onEvent({
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        })
        return
      }

      if (!toolCalls.length) {
        onEvent({ type: 'assistant_done', content: assistantText })
        this.history.push({ role: 'assistant', content: assistantText })
        return
      }

      const assistantMsg: OpenAI.Chat.ChatCompletionAssistantMessageParam = {
        role: 'assistant',
        content: assistantText || null,
        tool_calls: toolCalls.map(tc => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        })),
      }
      messages.push(assistantMsg)
      this.history.push(assistantMsg)

      if (assistantText) {
        onEvent({ type: 'assistant_done', content: assistantText })
      }

      for (const tc of toolCalls) {
        onEvent({ type: 'tool_start', name: tc.name, args: tc.arguments })
        const { text, outcome } = await executeTool(tc.name, tc.arguments, this.hitl.request)
        onEvent({ type: 'tool_result', name: tc.name, result: text, outcome })
        const toolMsg: OpenAI.Chat.ChatCompletionToolMessageParam = {
          role: 'tool',
          tool_call_id: tc.id,
          content: text,
        }
        messages.push(toolMsg)
        this.history.push(toolMsg)
      }
    }

    const last = lastToolOutcome()
    const fallback = last
      ? [
          last.title || '本轮工具已执行完毕。',
          last.urls.length ? `打开地址：${last.urls.join(' 、 ')}` : '',
          last.errors
            .map(e => `错误位置：${e.file}${e.line ? `:${e.line}` : ''} — ${e.message}`)
            .join('\n'),
          '已达到最大工具轮次。若任务未完成，请继续发一句即可。',
        ]
          .filter(Boolean)
          .join('\n')
      : '已达到最大工具轮次，请继续提问。'
    onEvent({ type: 'assistant_done', content: fallback })
  }
}

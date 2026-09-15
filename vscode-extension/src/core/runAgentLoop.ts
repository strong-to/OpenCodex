import type OpenAI from 'openai'
import {
  addUsage,
  emptyUsage,
  summarizeUsage,
  usageFromChunk,
  type TokenUsage,
  type UsageSummary,
} from './usageMeter.js'

export type ChatImage = {
  mime: string
  data: string
  name?: string
}

export type AgentLoopEvent =
  | { type: 'status'; message: string }
  | { type: 'assistant_delta'; delta: string }
  | { type: 'assistant_done'; content: string }
  | { type: 'tool_start'; name: string; args: string }
  | { type: 'tool_result'; name: string; result: string }
  | { type: 'usage'; usage: UsageSummary }
  | { type: 'error'; message: string }

type ChatMessage =
  | OpenAI.Chat.ChatCompletionMessageParam
  | OpenAI.Chat.ChatCompletionToolMessageParam

export interface AgentLoopResult {
  content: string
  usage: UsageSummary
}

export async function runAgentLoop(options: {
  client: {
    chat: {
      completions: {
        create: (
          body: OpenAI.Chat.ChatCompletionCreateParams
        ) => Promise<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>>
      }
    }
  }
  model: string
  visionModel: string
  temperature: number
  maxTokens?: number
  tools: OpenAI.Chat.ChatCompletionTool[]
  systemPrompt: string
  history: ChatMessage[]
  userMessage: string
  images?: ChatImage[]
  executeTool: (name: string, argsJson: string) => Promise<string>
  onEvent: (event: AgentLoopEvent) => void
  maxRounds?: number
}): Promise<AgentLoopResult> {
  const pics = (options.images || []).slice(0, 4).filter(img => img?.data && img?.mime)
  const historyText = pics.length
    ? `${options.userMessage}\n[附图 ${pics.length} 张${pics.map(p => (p.name ? `：${p.name}` : '')).join('')}]`
    : options.userMessage

  options.history.push({ role: 'user', content: historyText })

  const userContent: OpenAI.Chat.ChatCompletionUserMessageParam['content'] = pics.length
    ? [
        { type: 'text', text: options.userMessage },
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
    ? options.model.toLowerCase().includes('vision')
      ? options.model
      : options.visionModel
    : options.model

  const messages: ChatMessage[] = [
    { role: 'system', content: options.systemPrompt },
    ...options.history.slice(0, -1),
    { role: 'user', content: userContent },
  ]

  const totals = emptyUsage()
  const maxRounds = options.maxRounds ?? 8
  let lastAssistant = ''

  const createStream = async (useTools: boolean, withUsage: boolean) =>
    options.client.chat.completions.create({
      model,
      messages: messages as OpenAI.Chat.ChatCompletionMessageParam[],
      ...(useTools && options.tools.length ? { tools: options.tools } : {}),
      temperature: options.temperature,
      max_tokens: options.maxTokens,
      stream: true,
      ...(withUsage ? { stream_options: { include_usage: true } } : {}),
    })

  for (let round = 0; round < maxRounds; round++) {
    options.onEvent({
      type: 'status',
      message: round === 0 ? '思考中…' : `继续执行（第 ${round + 1} 轮）…`,
    })

    let assistantText = ''
    const toolCalls: Array<{ id: string; name: string; arguments: string }> = []

    try {
      let stream
      try {
        stream = await createStream(true, true)
      } catch (firstErr) {
        const hint = firstErr instanceof Error ? firstErr.message : String(firstErr)
        if (/stream_options|include_usage/i.test(hint)) {
          stream = await createStream(true, false)
        } else if (pics.length && /tool|image|vision/i.test(hint)) {
          stream = await createStream(false, false)
        } else {
          throw firstErr
        }
      }

      const toolAcc = new Map<number, { id: string; name: string; arguments: string }>()

      for await (const chunk of stream) {
        const piece = usageFromChunk(chunk.usage)
        if (piece) addUsage(totals, piece)
        const choice = chunk.choices[0]
        if (!choice) continue
        const delta = choice.delta
        if (delta?.content) {
          assistantText += delta.content
          options.onEvent({ type: 'assistant_delta', delta: delta.content })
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
      const message = err instanceof Error ? err.message : String(err)
      options.onEvent({ type: 'error', message })
      const usage = summarizeUsage(model, totals)
      options.onEvent({ type: 'usage', usage })
      return { content: lastAssistant || `请求失败：${message}`, usage }
    }

    lastAssistant = assistantText

    if (!toolCalls.length) {
      options.onEvent({ type: 'assistant_done', content: assistantText })
      options.history.push({ role: 'assistant', content: assistantText })
      const usage = summarizeUsage(model, totals)
      options.onEvent({ type: 'usage', usage })
      return { content: assistantText, usage }
    }

    const assistantMsg: OpenAI.Chat.ChatCompletionAssistantMessageParam = {
      role: 'assistant',
      content: assistantText || null,
      tool_calls: toolCalls.map(tc => ({
        id: tc.id,
        type: 'function' as const,
        function: { name: tc.name, arguments: tc.arguments },
      })),
    }
    messages.push(assistantMsg)
    options.history.push(assistantMsg)

    if (assistantText) {
      options.onEvent({ type: 'assistant_done', content: assistantText })
    }

    for (const tc of toolCalls) {
      options.onEvent({ type: 'tool_start', name: tc.name, args: tc.arguments })
      const text = await options.executeTool(tc.name, tc.arguments)
      options.onEvent({ type: 'tool_result', name: tc.name, result: text })
      const toolMsg: OpenAI.Chat.ChatCompletionToolMessageParam = {
        role: 'tool',
        tool_call_id: tc.id,
        content: text,
      }
      messages.push(toolMsg)
      options.history.push(toolMsg)
    }
  }

  const fallback = '已达到最大工具轮次，请继续提问。'
  options.onEvent({ type: 'assistant_done', content: fallback })
  const usage = summarizeUsage(model, totals)
  options.onEvent({ type: 'usage', usage })
  return { content: fallback, usage }
}

export function historyToPlain(
  history: ChatMessage[]
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = []
  for (const msg of history) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue
    const content = typeof msg.content === 'string' ? msg.content : ''
    if (!content) continue
    out.push({ role: msg.role, content })
  }
  return out
}

export type { TokenUsage, UsageSummary }

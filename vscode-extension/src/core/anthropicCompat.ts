import type OpenAI from 'openai'

type OaiMessage = OpenAI.Chat.ChatCompletionMessageParam

export function anthropicMessagesUrl(baseUrl: string): string {
  const raw = (baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '')
  if (raw.endsWith('/messages')) return raw
  if (raw.endsWith('/v1')) return `${raw}/messages`
  return `${raw}/v1/messages`
}

function parseDataUrl(url: string): { media: string; data: string } | null {
  const m = /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,(.+)$/i.exec(url)
  if (!m) return null
  const media = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase()
  return { media, data: m[2] }
}

function textFromContent(content: OaiMessage['content']): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map(part => {
      if (!part || typeof part !== 'object') return ''
      if ('type' in part && part.type === 'text' && 'text' in part) return String(part.text || '')
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

export function toAnthropicPayload(params: {
  model: string
  messages: OaiMessage[]
  tools?: OpenAI.Chat.ChatCompletionTool[]
  temperature?: number | null
  max_tokens?: number | null
}): {
  model: string
  max_tokens: number
  temperature?: number
  system?: string
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>
  tools?: Array<{ name: string; description?: string; input_schema: Record<string, unknown> }>
  stream: true
} {
  const systemParts: string[] = []
  const converted: Array<{ role: 'user' | 'assistant'; content: unknown }> = []

  const pushUserBlocks = (blocks: unknown[]) => {
    converted.push({ role: 'user', content: blocks })
  }

  for (const msg of params.messages) {
    if (msg.role === 'system') {
      const t = textFromContent(msg.content as OaiMessage['content'])
      if (t) systemParts.push(t)
      continue
    }
    if (msg.role === 'tool') {
      const toolMsg = msg as OpenAI.Chat.ChatCompletionToolMessageParam
      const last = converted[converted.length - 1]
      const block = {
        type: 'tool_result',
        tool_use_id: toolMsg.tool_call_id,
        content: typeof toolMsg.content === 'string' ? toolMsg.content : JSON.stringify(toolMsg.content),
      }
      if (last && last.role === 'user' && Array.isArray(last.content)) {
        ;(last.content as unknown[]).push(block)
      } else {
        pushUserBlocks([block])
      }
      continue
    }
    if (msg.role === 'assistant') {
      const assistant = msg as OpenAI.Chat.ChatCompletionAssistantMessageParam
      const blocks: unknown[] = []
      const text = textFromContent(assistant.content)
      if (text) blocks.push({ type: 'text', text })
      for (const tc of assistant.tool_calls || []) {
        if (tc.type !== 'function') continue
        let input: Record<string, unknown> = {}
        try {
          input = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>
        } catch {
          input = { _raw: tc.function.arguments || '' }
        }
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.function.name,
          input,
        })
      }
      converted.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] })
      continue
    }
    if (msg.role === 'user') {
      const content = msg.content
      if (typeof content === 'string') {
        converted.push({ role: 'user', content })
        continue
      }
      if (!Array.isArray(content)) {
        converted.push({ role: 'user', content: '' })
        continue
      }
      const blocks: unknown[] = []
      for (const part of content) {
        if (!part || typeof part !== 'object') continue
        if ('type' in part && part.type === 'text' && 'text' in part) {
          blocks.push({ type: 'text', text: String(part.text || '') })
        }
        if ('type' in part && part.type === 'image_url' && 'image_url' in part) {
          const url = String((part.image_url as { url?: string })?.url || '')
          const parsed = parseDataUrl(url)
          if (parsed) {
            blocks.push({
              type: 'image',
              source: { type: 'base64', media_type: parsed.media, data: parsed.data },
            })
          }
        }
      }
      converted.push({ role: 'user', content: blocks.length ? blocks : '' })
    }
  }

  const tools = (params.tools || [])
    .filter(t => t.type === 'function')
    .map(t => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: (t.function.parameters as Record<string, unknown>) || { type: 'object', properties: {} },
    }))

  return {
    model: params.model,
    max_tokens: params.max_tokens || 8192,
    temperature: params.temperature ?? undefined,
    system: systemParts.join('\n\n') || undefined,
    messages: converted,
    tools: tools.length ? tools : undefined,
    stream: true,
  }
}

function oaiChunk(delta: OpenAI.Chat.ChatCompletionChunk.Choice.Delta, usage?: OpenAI.CompletionUsage): OpenAI.Chat.ChatCompletionChunk {
  return {
    id: 'nock-anthropic',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'anthropic',
    choices: [{ index: 0, delta, finish_reason: null, logprobs: null }],
    ...(usage ? { usage } : {}),
  }
}

export async function* streamAnthropicChunks(
  apiKey: string,
  url: string,
  payload: ReturnType<typeof toAnthropicPayload>
): AsyncGenerator<OpenAI.Chat.ChatCompletionChunk> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Anthropic ${res.status}: ${text.slice(0, 500) || res.statusText}`)
  }
  if (!res.body) throw new Error('Anthropic 没有返回流')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const toolIndexByBlock = new Map<number, number>()
  let nextToolIndex = 0

  const flushEvent = function* (raw: string): Generator<OpenAI.Chat.ChatCompletionChunk> {
    const line = raw
      .split('\n')
      .map(l => l.trim())
      .find(l => l.startsWith('data:'))
    if (!line) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(data) as Record<string, unknown>
    } catch {
      return
    }
    const type = String(ev.type || '')
    if (type === 'content_block_start') {
      const index = Number(ev.index ?? 0)
      const block = ev.content_block as { type?: string; id?: string; name?: string } | undefined
      if (block?.type === 'tool_use') {
        const toolIndex = nextToolIndex++
        toolIndexByBlock.set(index, toolIndex)
        yield oaiChunk({
          role: 'assistant',
          tool_calls: [
            {
              index: toolIndex,
              id: String(block.id || ''),
              type: 'function',
              function: { name: String(block.name || ''), arguments: '' },
            },
          ],
        })
      }
      return
    }
    if (type === 'content_block_delta') {
      const index = Number(ev.index ?? 0)
      const delta = ev.delta as { type?: string; text?: string; partial_json?: string } | undefined
      if (delta?.type === 'text_delta' && delta.text) {
        yield oaiChunk({ content: delta.text })
      }
      if (delta?.type === 'input_json_delta' && delta.partial_json) {
        const toolIndex = toolIndexByBlock.get(index) ?? 0
        yield oaiChunk({
          tool_calls: [
            {
              index: toolIndex,
              type: 'function',
              function: { arguments: delta.partial_json },
            },
          ],
        })
      }
      return
    }
    if (type === 'message_delta') {
      const usage = ev.usage as { input_tokens?: number; output_tokens?: number } | undefined
      if (usage) {
        yield oaiChunk(
          {},
          {
            prompt_tokens: Number(usage.input_tokens || 0),
            completion_tokens: Number(usage.output_tokens || 0),
            total_tokens: Number(usage.input_tokens || 0) + Number(usage.output_tokens || 0),
          }
        )
      }
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const parts = buf.split('\n\n')
    buf = parts.pop() || ''
    for (const part of parts) {
      yield* flushEvent(part)
    }
  }
  if (buf.trim()) yield* flushEvent(buf)
}

export function anthropicSelfCheck(): string[] {
  const errors: string[] = []
  const payload = toAnthropicPayload({
    model: 'claude-sonnet-4-0',
    messages: [
      { role: 'system', content: 'you are nock' },
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'grep', arguments: '{"pattern":"foo"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'src/a.ts:1' },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'grep',
          description: 'search',
          parameters: { type: 'object', properties: { pattern: { type: 'string' } } },
        },
      },
    ],
  })
  if (payload.system !== 'you are nock') errors.push('system 未抽出')
  if (payload.messages.length !== 3) errors.push(`messages 应为 3，实际 ${payload.messages.length}`)
  const last = payload.messages[2]
  if (last.role !== 'user' || !Array.isArray(last.content)) errors.push('tool_result 未合并为 user')
  else if ((last.content[0] as { type?: string }).type !== 'tool_result') errors.push('缺 tool_result')
  if (!payload.tools?.[0] || payload.tools[0].name !== 'grep') errors.push('tools 未转换')
  if (anthropicMessagesUrl('https://api.anthropic.com') !== 'https://api.anthropic.com/v1/messages') {
    errors.push('URL 归一化失败')
  }
  return errors
}

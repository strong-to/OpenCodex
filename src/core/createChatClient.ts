import OpenAI from 'openai'
import { isAnthropicBaseUrl } from './providers.js'
import { anthropicMessagesUrl, streamAnthropicChunks, toAnthropicPayload } from './anthropicCompat.js'

export type NockChatClient = {
  chat: {
    completions: {
      create: (body: OpenAI.Chat.ChatCompletionCreateParams) => Promise<AsyncIterable<OpenAI.Chat.ChatCompletionChunk>>
    }
  }
}

function openaiHeaders(baseUrl: string): Record<string, string> | undefined {
  const u = (baseUrl || '').toLowerCase()
  if (u.includes('openrouter')) {
    return {
      'HTTP-Referer': 'https://github.com/strong-to/OpenCodex',
      'X-Title': 'Nock',
    }
  }
  return undefined
}

function wrapOpenAI(client: OpenAI): NockChatClient {
  return {
    chat: {
      completions: {
        create: async (body: OpenAI.Chat.ChatCompletionCreateParams) => {
          const stream = await client.chat.completions.create({
            ...body,
            stream: true,
          } as OpenAI.Chat.ChatCompletionCreateParamsStreaming)
          return stream
        },
      },
    },
  }
}

export function createChatClient(options: { apiKey: string; baseUrl: string }): NockChatClient {
  const baseUrl = options.baseUrl || 'https://api.deepseek.com/v1'
  if (isAnthropicBaseUrl(baseUrl)) {
    const url = anthropicMessagesUrl(baseUrl)
    return {
      chat: {
        completions: {
          create: async body => {
            const payload = toAnthropicPayload({
              model: String(body.model),
              messages: (body.messages || []) as OpenAI.Chat.ChatCompletionMessageParam[],
              tools: body.tools as OpenAI.Chat.ChatCompletionTool[] | undefined,
              temperature: body.temperature,
              max_tokens: body.max_tokens,
            })
            return streamAnthropicChunks(options.apiKey, url, payload)
          },
        },
      },
    }
  }

  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: baseUrl,
    defaultHeaders: openaiHeaders(baseUrl),
  })
  return wrapOpenAI(client)
}

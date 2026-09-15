export type ModelProvider = {
  id: string
  label: string
  baseUrl: string
  model: string
  keyUrl: string
  hint: string
  protocol: 'openai' | 'anthropic'
  /** 默认需要 Key。Ollama 等本地服务可设为 false。 */
  requiresKey?: boolean
  defaultKey?: string
}

/** 热门写代码 API。 */
export const MODEL_PROVIDERS: ModelProvider[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    hint: '默认，便宜，OpenAI 协议',
    protocol: 'openai',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    keyUrl: 'https://platform.openai.com/api-keys',
    hint: '官方 GPT',
    protocol: 'openai',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-sonnet-4',
    keyUrl: 'https://openrouter.ai/keys',
    hint: '一个 Key 可调 Claude / GPT / Gemini 等',
    protocol: 'openai',
  },
  {
    id: 'anthropic',
    label: 'Anthropic（官方）',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-0',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    hint: '官方 Messages API，Nock 内置翻译层',
    protocol: 'anthropic',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    model: 'gemini-2.0-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
    hint: '官方 OpenAI 兼容端',
    protocol: 'openai',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-Coder-32B-Instruct',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    hint: '国内，Qwen Coder 等',
    protocol: 'openai',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    keyUrl: 'https://console.groq.com/keys',
    hint: '速度快',
    protocol: 'openai',
  },
  {
    id: 'kimi',
    label: 'Kimi / Moonshot',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k2-turbo-preview',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    hint: '月之暗面',
    protocol: 'openai',
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-coder-plus',
    keyUrl: 'https://bailian.console.aliyun.com/',
    hint: '阿里云 OpenAI 兼容模式',
    protocol: 'openai',
  },
  {
    id: 'ollama',
    label: 'Ollama（本地）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5-coder',
    keyUrl: 'https://ollama.com/download',
    hint: '本地模型，无需云端 Key',
    protocol: 'openai',
    requiresKey: false,
    defaultKey: 'ollama',
  },
]

export function isAnthropicBaseUrl(baseUrl: string): boolean {
  const u = (baseUrl || '').toLowerCase()
  if (!u.includes('anthropic.com')) return false
  if (u.includes('openrouter')) return false
  return true
}

export function providerFromBaseUrl(baseUrl: string): ModelProvider | undefined {
  const u = (baseUrl || '').replace(/\/+$/, '').toLowerCase()
  return MODEL_PROVIDERS.find(p => u.startsWith(p.baseUrl.replace(/\/+$/, '').toLowerCase()))
}

export function providerLabel(baseUrl: string): string {
  const hit = providerFromBaseUrl(baseUrl)
  if (hit) return hit.label.replace(/（官方）/, '')
  const u = (baseUrl || '').toLowerCase()
  if (u.includes('deepseek')) return 'DeepSeek'
  if (u.includes('openai.com')) return 'OpenAI'
  if (u.includes('openrouter')) return 'OpenRouter'
  if (u.includes('anthropic')) return 'Anthropic'
  if (u.includes('googleapis') || u.includes('gemini')) return 'Gemini'
  if (u.includes('siliconflow')) return '硅基流动'
  if (u.includes('dashscope') || u.includes('aliyuncs')) return '通义'
  if (u.includes('groq')) return 'Groq'
  if (u.includes('moonshot') || u.includes('kimi')) return 'Kimi'
  if (u.includes('11434') || u.includes('ollama')) return 'Ollama'
  return 'API'
}

export function providerById(id: string): ModelProvider | undefined {
  return MODEL_PROVIDERS.find(p => p.id === id)
}

export function providerNeedsKey(provider: ModelProvider): boolean {
  return provider.requiresKey !== false
}

/** 该模型 ID 是另一家服务的默认值，说明被错误地写进了当前服务。 */
export function isForeignCatalogModel(providerId: string, model: string): boolean {
  const m = (model || '').trim()
  if (!m) return false
  const self = providerById(providerId)
  if (self && self.model === m) return false
  return MODEL_PROVIDERS.some(p => p.id !== providerId && p.model === m)
}

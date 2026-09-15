export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  cachedTokens: number
}

export interface UsageSummary extends TokenUsage {
  model: string
  yuan: number
  label: string
}

type Rate = { inputMiss: number; inputHit: number; output: number }

/** DeepSeek 官方价：元 / 百万 tokens。高峰为闲时的 2 倍。 */
const FLASH: Rate = { inputMiss: 1.5, inputHit: 0.05, output: 4.5 }
const PRO: Rate = { inputMiss: 4.5, inputHit: 0.15, output: 13.5 }

function isBeijingPeak(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now)
  const weekday = parts.find(p => p.type === 'weekday')?.value || ''
  const hour = Number(parts.find(p => p.type === 'hour')?.value || 0)
  if (weekday === 'Sat' || weekday === 'Sun') return false
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
}

function pickRate(model: string): Rate {
  const id = model.toLowerCase()
  if (id.includes('pro') && !id.includes('flash')) return PRO
  return FLASH
}

export function estimateYuan(model: string, usage: TokenUsage, at = new Date()): number {
  const rate = pickRate(model)
  const mul = isBeijingPeak(at) ? 2 : 1
  const cached = Math.min(usage.cachedTokens, usage.promptTokens)
  const miss = Math.max(0, usage.promptTokens - cached)
  const yuan =
    (miss / 1_000_000) * rate.inputMiss * mul +
    (cached / 1_000_000) * rate.inputHit * mul +
    (usage.completionTokens / 1_000_000) * rate.output * mul
  return yuan
}

export function formatYuan(yuan: number): string {
  if (yuan <= 0) return '¥0.00'
  if (yuan < 0.01) return `¥${yuan.toFixed(4)}`
  return `¥${yuan.toFixed(2)}`
}

export function summarizeUsage(model: string, usage: TokenUsage): UsageSummary {
  const tokens = usage.promptTokens + usage.completionTokens
  const tokenLabel = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens)
  const deepseek = /deepseek|flash-vision/i.test(model)
  const yuan = deepseek ? estimateYuan(model, usage) : 0
  const label = deepseek
    ? `约 ${formatYuan(yuan)} · ${tokenLabel} tokens`
    : `${tokenLabel} tokens · 以服务商账单为准`
  return {
    ...usage,
    model,
    yuan,
    label,
  }
}

export function emptyUsage(): TokenUsage {
  return { promptTokens: 0, completionTokens: 0, cachedTokens: 0 }
}

export function addUsage(target: TokenUsage, extra: TokenUsage): void {
  target.promptTokens += extra.promptTokens
  target.completionTokens += extra.completionTokens
  target.cachedTokens += extra.cachedTokens
}

export function usageFromChunk(usage: {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
} | null | undefined): TokenUsage | null {
  if (!usage) return null
  const prompt = Number(usage.prompt_tokens || 0)
  const completion = Number(usage.completion_tokens || 0)
  if (!prompt && !completion) return null
  return {
    promptTokens: prompt,
    completionTokens: completion,
    cachedTokens: Number(usage.prompt_tokens_details?.cached_tokens || 0),
  }
}

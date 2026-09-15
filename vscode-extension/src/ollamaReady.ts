export type OllamaProbe =
  | { ok: true; model: string; models: string[] }
  | { ok: false; reason: 'offline' | 'no_model'; models: string[]; detail: string }

function originFromBaseUrl(baseUrl: string): string {
  const raw = (baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/+$/, '')
  return raw.replace(/\/v1$/i, '') || 'http://127.0.0.1:11434'
}

function namesFromTags(json: unknown): string[] {
  if (!json || typeof json !== 'object') return []
  const models = (json as { models?: Array<{ name?: string; model?: string }> }).models
  if (!Array.isArray(models)) return []
  return models.map(m => String(m?.name || m?.model || '')).filter(Boolean)
}

function matchModel(want: string, names: string[]): string | undefined {
  const n = want.toLowerCase().replace(/:latest$/, '')
  const exact = names.find(x => {
    const id = x.toLowerCase()
    return id === n || id === `${n}:latest` || id.startsWith(`${n}:`)
  })
  return exact
}

function pickFallback(names: string[]): string | undefined {
  return (
    names.find(x => /coder|qwen/i.test(x)) ||
    names.find(x => /llama|mistral|gemma/i.test(x)) ||
    names[0]
  )
}

export async function probeOllama(baseUrl: string, wantModel: string): Promise<OllamaProbe> {
  const origin = originFromBaseUrl(baseUrl)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 2500)
  try {
    const res = await fetch(`${origin}/api/tags`, { signal: ctrl.signal })
    if (!res.ok) {
      return {
        ok: false,
        reason: 'offline',
        models: [],
        detail: `Ollama 返回 ${res.status}。请确认本机已执行 ollama serve。`,
      }
    }
    const names = namesFromTags(await res.json())
    if (!names.length) {
      return {
        ok: false,
        reason: 'no_model',
        models: [],
        detail: `Ollama 已启动，但还没有模型。终端执行：ollama pull ${wantModel}`,
      }
    }
    const hit = matchModel(wantModel, names) || pickFallback(names)
    if (!hit) {
      return {
        ok: false,
        reason: 'no_model',
        models: names,
        detail: `Ollama 已启动，但还没有模型。终端执行：ollama pull ${wantModel}`,
      }
    }
    return { ok: true, model: hit, models: names }
  } catch {
    return {
      ok: false,
      reason: 'offline',
      models: [],
      detail: '本机没有检测到 Ollama（默认 http://127.0.0.1:11434）。请先安装并运行 ollama serve。',
    }
  } finally {
    clearTimeout(timer)
  }
}

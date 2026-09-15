import * as vscode from 'vscode'
import {
  MODEL_PROVIDERS,
  isForeignCatalogModel,
  providerById,
  providerFromBaseUrl,
  providerNeedsKey,
  type ModelProvider,
} from './core/providers'

const STATE_ACTIVE = 'nock.activeProvider'
const STATE_MODELS = 'nock.providerModels'
const STATE_URLS = 'nock.providerBaseUrls'

function secretName(id: string): string {
  return `nock.apiKey.${id}`
}

function stripSlash(url: string): string {
  return (url || '').replace(/\/+$/, '')
}

export class ProviderProfiles {
  private keys = new Map<string, string>()
  private models: Record<string, string> = {}
  private urls: Record<string, string> = {}
  private activeId = 'deepseek'
  private readonly ready: Promise<void>

  constructor(private readonly context: vscode.ExtensionContext) {
    this.ready = this.hydrate()
  }

  whenReady(): Promise<void> {
    return this.ready
  }

  getActiveId(): string {
    return this.activeId
  }

  getActiveProvider(): ModelProvider | undefined {
    return providerById(this.activeId)
  }

  /** 仅返回该服务自己存过的 Key，不含默认占位。 */
  getStoredKey(id: string): string {
    return this.keys.get(id) || ''
  }

  getKey(id: string): string {
    const p = providerById(id)
    return this.keys.get(id) || p?.defaultKey || ''
  }

  hasUsableKey(id: string): boolean {
    const p = providerById(id)
    if (!p) return Boolean(this.keys.get(id))
    if (!providerNeedsKey(p)) return true
    return Boolean(this.keys.get(id))
  }

  getModel(id: string): string {
    const stored = this.models[id]
    if (stored && !isForeignCatalogModel(id, stored)) return stored
    return providerById(id)?.model || ''
  }

  getBaseUrl(id: string): string {
    return this.urls[id] || providerById(id)?.baseUrl || ''
  }

  async setKey(id: string, key: string): Promise<void> {
    const trimmed = key.trim()
    if (trimmed) {
      this.keys.set(id, trimmed)
      await this.context.secrets.store(secretName(id), trimmed)
    } else {
      this.keys.delete(id)
      await this.context.secrets.delete(secretName(id))
    }
  }

  async setModel(id: string, model: string): Promise<void> {
    const p = providerById(id)
    const trimmed = model.trim()
    if (!trimmed || trimmed === p?.model) delete this.models[id]
    else if (isForeignCatalogModel(id, trimmed)) delete this.models[id]
    else this.models[id] = trimmed
    await this.context.globalState.update(STATE_MODELS, this.models)
  }

  async setBaseUrl(id: string, url: string): Promise<void> {
    const trimmed = stripSlash(url.trim())
    const catalog = stripSlash(providerById(id)?.baseUrl || '')
    if (!trimmed || trimmed === catalog) delete this.urls[id]
    else this.urls[id] = url.trim()
    await this.context.globalState.update(STATE_URLS, this.urls)
  }

  async setActive(id: string): Promise<void> {
    this.activeId = id
    await this.context.globalState.update(STATE_ACTIVE, id)
  }

  private async hydrate(): Promise<void> {
    this.models = { ...(this.context.globalState.get<Record<string, string>>(STATE_MODELS) || {}) }
    this.urls = { ...(this.context.globalState.get<Record<string, string>>(STATE_URLS) || {}) }
    const storedActive = this.context.globalState.get<string>(STATE_ACTIVE)

    for (const p of MODEL_PROVIDERS) {
      const k = await this.context.secrets.get(secretName(p.id))
      if (k) this.keys.set(p.id, k)
    }

    const nock = vscode.workspace.getConfiguration('nock')
    const cfg = vscode.workspace.getConfiguration('codepilot')
    await this.readPerProviderSettings(nock)
    await this.readPerProviderSettings(cfg)

    const settingsKey = cfg.get<string>('apiKey')?.trim() || ''
    const settingsModel = cfg.get<string>('model')?.trim() || ''
    const settingsUrl = cfg.get<string>('baseUrl')?.trim() || ''
    const settingsActive =
      nock.get<string>('provider')?.trim() || cfg.get<string>('activeProvider')?.trim() || ''
    const inferred = providerFromBaseUrl(settingsUrl)

    this.activeId =
      (settingsActive && providerById(settingsActive)?.id) ||
      (storedActive && providerById(storedActive)?.id) ||
      inferred?.id ||
      MODEL_PROVIDERS[0].id

    await this.migrateLegacyKey(settingsKey, inferred?.id, settingsModel)
    await this.reclaimMisattributedKeys(settingsModel)
    await this.scrubContaminatedProfiles()

    if (settingsModel && !isForeignCatalogModel(this.activeId, settingsModel)) {
      if (!this.models[this.activeId]) await this.setModel(this.activeId, settingsModel)
    }
    if (settingsUrl && providerFromBaseUrl(settingsUrl)?.id === this.activeId) {
      await this.setBaseUrl(this.activeId, settingsUrl)
    }
    if (this.keys.get('ollama') === 'ollama') {
      await this.setKey('ollama', '')
    }
    await this.setActive(this.activeId)
  }

  private async readPerProviderSettings(cfg: vscode.WorkspaceConfiguration): Promise<void> {
    for (const p of MODEL_PROVIDERS) {
      const key = cfg.get<string>(`${p.id}.apiKey`)?.trim() || ''
      const model = cfg.get<string>(`${p.id}.model`)?.trim() || ''
      if (key && key !== 'ollama' && !this.keys.get(p.id)) await this.setKey(p.id, key)
      if (model && !isForeignCatalogModel(p.id, model) && !this.models[p.id]) {
        await this.setModel(p.id, model)
      }
    }
  }

  private async migrateLegacyKey(
    settingsKey: string,
    inferredId: string | undefined,
    settingsModel: string
  ): Promise<void> {
    if (!settingsKey) return
    const modelOwner = MODEL_PROVIDERS.find(p => p.model === settingsModel)?.id
    const owned = [...this.keys.entries()].find(([, k]) => k === settingsKey)
    if (owned) return
    const target = modelOwner || inferredId || this.activeId
    if (!this.keys.get(target)) await this.setKey(target, settingsKey)
  }

  private async reclaimMisattributedKeys(settingsModel: string): Promise<void> {
    const activeModel = this.models[this.activeId] || settingsModel
    if (!isForeignCatalogModel(this.activeId, activeModel)) return
    const owner = MODEL_PROVIDERS.find(p => p.model === activeModel)
    if (!owner || owner.id === this.activeId) return
    const misplaced = this.keys.get(this.activeId)
    if (misplaced && !this.keys.get(owner.id)) {
      await this.setKey(owner.id, misplaced)
    }
    await this.setKey(this.activeId, '')
    await this.setModel(this.activeId, providerById(this.activeId)?.model || '')
    this.activeId = owner.id
  }

  private async scrubContaminatedProfiles(): Promise<void> {
    const byKey = new Map<string, string[]>()
    for (const [id, key] of this.keys) {
      const list = byKey.get(key) || []
      list.push(id)
      byKey.set(key, list)
    }
    for (const [, ids] of byKey) {
      if (ids.length < 2) continue
      const keeper =
        ids.find(id => !isForeignCatalogModel(id, this.models[id] || '')) ||
        ids.find(id => id === 'deepseek') ||
        ids[0]
      for (const id of ids) {
        if (id === keeper) continue
        await this.setKey(id, '')
        if (isForeignCatalogModel(id, this.models[id] || '')) {
          await this.setModel(id, providerById(id)?.model || '')
        }
      }
      if (ids.includes(this.activeId) && this.activeId !== keeper && !this.keys.get(this.activeId)) {
        this.activeId = keeper
      }
    }
    for (const p of MODEL_PROVIDERS) {
      if (this.models[p.id] && isForeignCatalogModel(p.id, this.models[p.id])) {
        await this.setModel(p.id, p.model)
      }
    }
  }
}

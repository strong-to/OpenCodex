import * as fs from 'fs'
import * as path from 'path'
import * as vscode from 'vscode'
import { OpenCodexAgent, type AgentEvent } from './agent/openCodexAgent'
import { HitlBridge, type HitlRequest } from './agent/hitlBridge'
import {
  MODEL_PROVIDERS,
  providerNeedsKey,
  type ModelProvider,
} from './core/providers'
import { ProviderProfiles } from './providerProfiles'
import { probeOllama } from './ollamaReady'

const ENV_KEYS: Record<string, string[]> = {
  deepseek: ['DEEPSEEK_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  groq: ['GROQ_API_KEY'],
  kimi: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  qwen: ['DASHSCOPE_API_KEY'],
  siliconflow: ['SILICONFLOW_API_KEY'],
}

async function updateConfig(section: string, key: string, value: string): Promise<void> {
  const cfg = vscode.workspace.getConfiguration(section)
  const inspected = cfg.inspect<string>(key)
  const target =
    inspected?.workspaceFolderValue !== undefined
      ? vscode.ConfigurationTarget.WorkspaceFolder
      : inspected?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global
  await cfg.update(key, value, target)
}

function settingValue(...values: Array<string | undefined>): string {
  for (const v of values) {
    const t = (v || '').trim()
    if (t) return t
  }
  return ''
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'opencodex.chatView'

  private view?: vscode.WebviewView
  private panel?: vscode.WebviewPanel
  private agent?: OpenCodexAgent
  private hitl?: HitlBridge
  private busy = false
  private chatLastActiveMs = 0
  private interceptingDrop = false
  private applyingProvider = false
  private readonly profiles: ProviderProfiles

  constructor(private readonly context: vscode.ExtensionContext) {
    this.profiles = new ProviderProfiles(context)
    void this.profiles.whenReady().then(async () => {
      await this.mirrorActiveToSettings()
      this.postStatus()
    })
    context.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs(e => {
        void this.interceptDroppedImages(e)
      }),
      vscode.workspace.onDidCreateFiles(e => {
        void this.interceptCreatedImages(e)
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (
          e.affectsConfiguration('nock') ||
          e.affectsConfiguration('codepilot') ||
          e.affectsConfiguration('opencodex')
        ) {
          this.agent = undefined
          void this.onSettingsChanged(e)
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.agent = undefined
        this.postStatus()
      })
    )
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    }
    this.attach(webviewView.webview)
    this.markChatActive()
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) this.markChatActive()
    })
    webviewView.onDidDispose(() => {
      if (this.view === webviewView) this.view = undefined
    })
  }

  async open(): Promise<void> {
    this.markChatActive()
    try {
      await vscode.commands.executeCommand('workbench.action.focusAuxiliaryBar')
    } catch {
      /* 旧版 VS Code 没有右侧栏命令 */
    }
    if (this.view) {
      this.view.show(false)
      return
    }
    try {
      await vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`)
      return
    } catch {
      /* ignore */
    }
    try {
      await vscode.commands.executeCommand('workbench.view.extension.codepilot')
    } catch {
      await this.openPanel()
    }
  }

  private async openPanel(): Promise<void> {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Two)
      return
    }

    const panel = vscode.window.createWebviewPanel(
      ChatViewProvider.viewType,
      'Nock',
      { viewColumn: vscode.ViewColumn.Two, preserveFocus: false },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
      }
    )
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.svg')
    this.panel = panel
    this.attach(panel.webview)
    this.markChatActive()
    panel.onDidChangeViewState(() => this.markChatActive())
    panel.onDidDispose(() => {
      this.panel = undefined
    })
  }

  clear(): void {
    this.agent?.clearHistory()
    this.post({ type: 'cleared' })
  }

  private markChatActive(): void {
    this.chatLastActiveMs = Date.now()
  }

  private attach(webview: vscode.Webview): void {
    webview.html = this.getHtml(webview)
    webview.onDidReceiveMessage(async msg => {
      this.markChatActive()
      if (msg?.type === 'chat') {
        await this.handleChat(
          String(msg.text || ''),
          Array.isArray(msg.images) ? msg.images : []
        )
      } else if (msg?.type === 'resume') {
        await this.handleResume()
      } else if (msg?.type === 'hitl_respond') {
        this.hitl?.respond(String(msg.id || ''), Boolean(msg.approved))
      } else if (msg?.type === 'clear') {
        this.agent?.clearHistory()
        this.post({ type: 'cleared' })
      } else if (msg?.type === 'ready') {
        this.postStatus()
      } else if (msg?.type === 'open_file') {
        await this.openFile(String(msg.path || ''), Number(msg.line) || undefined)
      } else if (msg?.type === 'open_url') {
        const url = String(msg.url || '')
        if (/^https?:\/\//i.test(url)) {
          await vscode.env.openExternal(vscode.Uri.parse(url))
        }
      } else if (msg?.type === 'pick_provider') {
        await this.pickProvider()
      } else if (msg?.type === 'read_images') {
        await this.readDroppedImages(Array.isArray(msg.uris) ? msg.uris : [])
      }
    })
  }

  private post(payload: unknown): void {
    void this.view?.webview.postMessage(payload)
    void this.panel?.webview.postMessage(payload)
  }

  private readWorkspaceEnvKey(providerId: string): string {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) return ''
    const names = [...(ENV_KEYS[providerId] || [])]
    try {
      const envPath = path.join(folder.uri.fsPath, '.env')
      if (!fs.existsSync(envPath)) return ''
      const text = fs.readFileSync(envPath, 'utf-8')
      const found = new Map<string, string>()
      for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        const m = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/)
        if (!m) continue
        let v = m[2].trim()
        if (
          (v.startsWith('"') && v.endsWith('"')) ||
          (v.startsWith("'") && v.endsWith("'"))
        ) {
          v = v.slice(1, -1)
        } else {
          const hash = v.search(/\s+#/)
          if (hash >= 0) v = v.slice(0, hash).trim()
        }
        found.set(m[1], v)
      }
      for (const name of names) {
        const v = found.get(name)
        if (v) return v
      }
    } catch {
      /* ignore */
    }
    return ''
  }

  private envKey(providerId: string): string {
    for (const name of ENV_KEYS[providerId] || []) {
      const v = process.env[name]?.trim()
      if (v) return v
    }
    return ''
  }

  private getConfig() {
    const nock = vscode.workspace.getConfiguration('nock')
    const cfg = vscode.workspace.getConfiguration('codepilot')
    const legacy = vscode.workspace.getConfiguration('opencodex')
    const active = this.profiles.getActiveProvider() || MODEL_PROVIDERS[0]
    const apiKey =
      this.profiles.getStoredKey(active.id) ||
      this.profiles.getKey(active.id) ||
      this.envKey(active.id) ||
      this.readWorkspaceEnvKey(active.id) ||
      ''
    return {
      apiKey,
      model: this.profiles.getModel(active.id),
      baseUrl: this.profiles.getBaseUrl(active.id),
      skillsDir:
        nock.get<string>('skillsDir')?.trim() ||
        cfg.get<string>('skillsDir')?.trim() ||
        legacy.get<string>('skillsDir')?.trim() ||
        '.dw/skills',
      provider: active,
    }
  }

  private async onSettingsChanged(e: vscode.ConfigurationChangeEvent): Promise<void> {
    await this.profiles.whenReady()
    if (this.applyingProvider) {
      this.postStatus()
      return
    }
    const nock = vscode.workspace.getConfiguration('nock')
    const codepilot = vscode.workspace.getConfiguration('codepilot')
    if (e.affectsConfiguration('nock.provider') || e.affectsConfiguration('codepilot.activeProvider')) {
      const selected =
        nock.get<string>('provider')?.trim() || codepilot.get<string>('activeProvider')?.trim() || ''
      if (selected && selected !== this.profiles.getActiveId()) {
        await this.useProvider(selected)
        return
      }
    }
    for (const p of MODEL_PROVIDERS) {
      if (
        e.affectsConfiguration(`nock.${p.id}.apiKey`) ||
        e.affectsConfiguration(`codepilot.${p.id}.apiKey`)
      ) {
        const nockInspect = nock.inspect<string>(`${p.id}.apiKey`)
        const cpInspect = codepilot.inspect<string>(`${p.id}.apiKey`)
        const userSet = (inspected: ReturnType<typeof nock.inspect<string>>) =>
          inspected?.globalValue !== undefined ||
          inspected?.workspaceValue !== undefined ||
          inspected?.workspaceFolderValue !== undefined
        if (userSet(nockInspect) || userSet(cpInspect)) {
          const value = settingValue(
            nock.get<string>(`${p.id}.apiKey`),
            codepilot.get<string>(`${p.id}.apiKey`)
          )
          await this.profiles.setKey(p.id, p.id === 'ollama' && value === 'ollama' ? '' : value)
        }
      }
    }
    this.postStatus()
  }

  async useProvider(id: string): Promise<void> {
    await this.profiles.whenReady()
    const provider = MODEL_PROVIDERS.find(p => p.id === id)
    if (!provider) return
    let key =
      this.profiles.getStoredKey(provider.id) ||
      this.envKey(provider.id) ||
      this.readWorkspaceEnvKey(provider.id)
    if (!providerNeedsKey(provider) && !key) {
      key = provider.defaultKey || 'ollama'
    }
    if (provider.id === 'ollama') {
      const want = this.profiles.getModel(provider.id) || provider.model
      const probe = await probeOllama(provider.baseUrl, want)
      if (!probe.ok) {
        const current = this.profiles.getActiveProvider()
        void vscode.window.showWarningMessage(probe.detail)
        await this.mirrorActiveToSettings()
        this.postStatus()
        return
      }
      if (probe.model !== want) {
        await this.profiles.setModel(provider.id, probe.model)
      }
      key = provider.defaultKey || 'ollama'
    }
    if (providerNeedsKey(provider) && !key) {
      const fromSettings = settingValue(
        vscode.workspace.getConfiguration('nock').get<string>(`${provider.id}.apiKey`),
        vscode.workspace.getConfiguration('codepilot').get<string>(`${provider.id}.apiKey`)
      )
      if (fromSettings) key = fromSettings
    }
    if (providerNeedsKey(provider) && !key) {
      const pasted = await this.promptForKey(provider)
      if (!pasted) {
        const current = this.profiles.getActiveProvider()
        void vscode.window.showWarningMessage(
          `未填写 ${provider.label} 的 Key，仍使用 ${current?.label || '当前服务'}`
        )
        await this.mirrorActiveToSettings()
        return
      }
      key = pasted
    }
    await this.applyProvider(provider, providerNeedsKey(provider) ? key : '')
    const model = this.profiles.getModel(provider.id)
    const extra =
      provider.id === 'ollama' ? '无需 API Key。' : ''
    void vscode.window.showInformationMessage(
      `已使用 ${provider.label}（${model}）${extra ? ` ${extra}` : ''}`
    )
  }

  private async applyProvider(provider: ModelProvider, apiKey: string): Promise<void> {
    await this.profiles.setActive(provider.id)
    if (apiKey) await this.profiles.setKey(provider.id, apiKey)
    await this.mirrorActiveToSettings()
    this.agent = undefined
    this.postStatus()
  }

  private async mirrorActiveToSettings(): Promise<void> {
    const provider = this.profiles.getActiveProvider()
    if (!provider) return
    this.applyingProvider = true
    try {
      await updateConfig('nock', 'provider', provider.id)
      for (const p of MODEL_PROVIDERS) {
        const key = this.profiles.getStoredKey(p.id)
        if (!key || (p.id === 'ollama' && key === 'ollama')) continue
        await updateConfig('nock', `${p.id}.apiKey`, key)
      }
      if (this.profiles.getStoredKey('ollama') === 'ollama') {
        await updateConfig('nock', 'ollama.apiKey', '')
      }
    } finally {
      this.applyingProvider = false
    }
  }

  private async promptForKey(provider: ModelProvider): Promise<string | undefined> {
    const action = await vscode.window.showInformationMessage(
      `${provider.label} 还没有配置 API Key，不能切换。`,
      { modal: true },
      '粘贴 Key',
      '打开申请页'
    )
    if (!action) return undefined
    if (action === '打开申请页') {
      await vscode.env.openExternal(vscode.Uri.parse(provider.keyUrl))
    }
    const key = await vscode.window.showInputBox({
      title: `Nock · ${provider.label}`,
      prompt: `粘贴 ${provider.label} 的 API Key`,
      placeHolder: 'sk-...',
      password: true,
      ignoreFocusOut: true,
    })
    const trimmed = key?.trim()
    return trimmed || undefined
  }

  private ensureAgent(): OpenCodexAgent {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) {
      throw new Error('请先打开一个工作区文件夹')
    }
    const config = this.getConfig()
    if (!config.apiKey) {
      throw new Error(`请先为 ${config.provider.label} 配置 API Key`)
    }

    this.hitl = new HitlBridge((req: HitlRequest) => {
      this.post({ type: 'hitl', request: req })
    })

    this.agent = new OpenCodexAgent(
      {
        apiKey: config.apiKey,
        model: config.model,
        baseUrl: config.baseUrl,
        skillsDir: config.skillsDir,
        workspaceRoot: folder.uri.fsPath,
      },
      this.hitl
    )
    return this.agent
  }

  async pickProvider(): Promise<void> {
    await this.profiles.whenReady()
    const activeId = this.profiles.getActiveId()
    const items = MODEL_PROVIDERS.map(p => {
      const configured = this.profiles.hasUsableKey(p.id)
      const model = this.profiles.getModel(p.id)
      let status = '尚未配置 Key'
      if (!providerNeedsKey(p)) status = '无需 Key，切换时检测本机是否已启动'
      else if (configured) status = '已配置 Key'
      return {
        label: p.label,
        description: model,
        detail: `${p.hint} · ${status}`,
        provider: p,
        picked: p.id === activeId,
      }
    })
    const picked = await vscode.window.showQuickPick(items, {
      title: 'Nock：选择模型服务',
      placeHolder: '未配置 Key 的服务不能直接切换。也可在设置里填写后点「使用」',
    })
    if (!picked) return
    await this.useProvider(picked.provider.id)
  }

  private postStatus(): void {
    void this.postStatusAsync()
  }

  private async postStatusAsync(): Promise<void> {
    await this.profiles.whenReady()
    const config = this.getConfig()
    const provider = config.provider.label.replace(/（官方）/, '')
    if (!config.apiKey) {
      this.post({
        type: 'status',
        needKey: true,
        model: config.model,
        provider,
        skills: [],
      })
      return
    }
    try {
      const agent = this.agent ?? this.ensureAgent()
      this.post({
        type: 'status',
        model: config.model,
        provider,
        skills: agent.getSkillNames(),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.post({
        type: 'status',
        model: config.model,
        provider,
        skills: [],
        error: /apiKey|API Key/i.test(message) ? undefined : message,
      })
    }
  }

  private async openFile(relPath: string, line?: number): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder || !relPath) return
    const abs = path.resolve(folder.uri.fsPath, relPath)
    const root = folder.uri.fsPath
    const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep
    if (abs !== root && !abs.startsWith(rootWithSep)) return
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs))
      const editor = await vscode.window.showTextDocument(doc, {
        preview: false,
        preserveFocus: true,
        viewColumn: vscode.ViewColumn.One,
      })
      if (line && line > 0) {
        const pos = new vscode.Position(Math.max(0, line - 1), 0)
        editor.selection = new vscode.Selection(pos, pos)
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
      }
    } catch (err) {
      this.post({
        type: 'error',
        message: `无法打开 ${relPath}：${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  private isChatTab(tab: vscode.Tab): boolean {
    const input = tab.input
    if (input instanceof vscode.TabInputWebview) {
      return (
        input.viewType === ChatViewProvider.viewType ||
        input.viewType.endsWith(ChatViewProvider.viewType) ||
        tab.label === 'Nock' || tab.label === 'CodePilot'
      )
    }
    return tab.label === 'Nock' || tab.label === 'CodePilot'
  }

  private findChatTab(): vscode.Tab | undefined {
    for (const group of vscode.window.tabGroups.all) {
      const hit = group.tabs.find(tab => this.isChatTab(tab))
      if (hit) return hit
    }
    return undefined
  }

  private uriFromTab(tab: vscode.Tab): vscode.Uri | undefined {
    const input = tab.input as { uri?: vscode.Uri } | undefined
    if (input?.uri) return input.uri
    if (input instanceof vscode.TabInputCustom) return input.uri
    if (input instanceof vscode.TabInputText) return input.uri
    return undefined
  }

  private isChatAcceptingDrops(): boolean {
    if (this.view?.visible) return true
    if (this.panel?.active || this.panel?.visible) return true
    return Date.now() - this.chatLastActiveMs < 15000
  }

  private isWorkspaceRootFile(uri: vscode.Uri): boolean {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) return false
    return path.dirname(uri.fsPath) === folder.uri.fsPath
  }

  private async closeTabsForUris(uris: vscode.Uri[]): Promise<void> {
    const want = new Set(uris.map(u => u.toString()))
    const tabs: vscode.Tab[] = []
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = this.uriFromTab(tab)
        if (uri && want.has(uri.toString())) tabs.push(tab)
      }
    }
    if (tabs.length) await vscode.window.tabGroups.close(tabs, true)
  }

  private async interceptDroppedImages(e: vscode.TabChangeEvent): Promise<void> {
    if (!this.panel || this.interceptingDrop || !e.opened.length) return
    if (!this.isChatAcceptingDrops()) return
    const chatTab = this.findChatTab()
    if (!chatTab) return
    const column = chatTab.group.viewColumn
    const toClose: vscode.Tab[] = []
    const uris: string[] = []
    for (const tab of e.opened) {
      if (tab.group.viewColumn !== column) continue
      const uri = this.uriFromTab(tab)
      if (!uri || !IMAGE_EXT.test(uri.fsPath)) continue
      uris.push(uri.toString())
      toClose.push(tab)
    }
    if (!uris.length) return
    this.interceptingDrop = true
    try {
      await vscode.window.tabGroups.close(toClose, true)
      this.panel.reveal(this.panel.viewColumn, false)
      await this.readDroppedImages(uris)
    } finally {
      this.interceptingDrop = false
    }
  }

  private async interceptCreatedImages(e: vscode.FileCreateEvent): Promise<void> {
    if (this.interceptingDrop || !this.isChatAcceptingDrops()) return
    const uris = e.files.filter(
      uri => IMAGE_EXT.test(uri.fsPath) && this.isWorkspaceRootFile(uri)
    )
    if (!uris.length) return
    this.interceptingDrop = true
    try {
      await this.readDroppedImages(uris.map(u => u.toString()))
      await this.closeTabsForUris(uris)
      for (const uri of uris) {
        try {
          await vscode.workspace.fs.delete(uri, { useTrash: true })
        } catch {
          /* ignore */
        }
      }
      await this.open()
    } finally {
      this.interceptingDrop = false
    }
  }

  private parseDropUri(raw: string): vscode.Uri | undefined {
    const value = raw.trim()
    if (!value) return undefined
    try {
      if (value.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(value)) {
        return vscode.Uri.file(value)
      }
      return vscode.Uri.parse(value)
    } catch {
      return undefined
    }
  }

  private async readDroppedImages(uris: unknown[]): Promise<void> {
    const mimeByExt: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.bmp': 'image/bmp',
      '.svg': 'image/svg+xml',
    }
    const files: Array<{ name: string; mime: string; data: string }> = []
    for (const item of uris) {
      if (files.length >= 4) break
      const uri = this.parseDropUri(String(item || ''))
      if (!uri) continue
      const ext = path.extname(uri.fsPath).toLowerCase()
      const mime = mimeByExt[ext]
      if (!mime) continue
      try {
        const bytes = await vscode.workspace.fs.readFile(uri)
        if (bytes.byteLength === 0 || bytes.byteLength > 8 * 1024 * 1024) continue
        files.push({
          name: path.basename(uri.fsPath),
          mime,
          data: Buffer.from(bytes).toString('base64'),
        })
      } catch {
        /* skip unreadable files */
      }
    }
    if (files.length) this.post({ type: 'attach_files', files })
  }

  private async handleChat(
    text: string,
    images: Array<{ mime?: string; data?: string; name?: string }> = []
  ): Promise<void> {
    const message = text.trim()
    const pics = images
      .filter(img => typeof img.data === 'string' && img.data.length > 0)
      .slice(0, 4)
      .map(img => ({
        mime: String(img.mime || 'image/png'),
        data: String(img.data).replace(/^data:[^;]+;base64,/, ''),
        name: String(img.name || 'image'),
      }))
    if ((!message && !pics.length) || this.busy) return
    if (!(await this.ensureProviderReady())) return

    this.busy = true
    this.post({
      type: 'user',
      text: message || '（附图）',
      images: pics.map(p => `data:${p.mime};base64,${p.data}`),
    })
    this.post({ type: 'busy', value: true })

    try {
      const agent = this.agent ?? this.ensureAgent()
      await agent.run(
        message || '请查看这些图片并给出结论。',
        event => this.forwardAgentEvent(event),
        pics
      )
    } catch (err) {
      this.postError(err)
    } finally {
      this.busy = false
      this.post({ type: 'busy', value: false })
    }
  }

  /**
   * 继续执行：达到轮次上限后，带着已有历史再跑一轮。
   * 不追加新的 user 消息，避免污染上下文。
   */
  private async handleResume(): Promise<void> {
    if (this.busy) return
    if (!this.agent) {
      this.post({ type: 'error', message: '没有可继续的任务，请重新发起对话。' })
      return
    }
    if (!(await this.ensureProviderReady())) return

    this.busy = true
    this.post({ type: 'busy', value: true })

    try {
      await this.agent.run('', event => this.forwardAgentEvent(event), [], { resume: true })
    } catch (err) {
      this.postError(err)
    } finally {
      this.busy = false
      this.post({ type: 'busy', value: false })
    }
  }

  /** 把 Agent 事件转成 webview 消息 */
  private forwardAgentEvent(event: AgentEvent): void {
    if (event.type === 'assistant_delta') {
      this.post({ type: 'assistant_delta', delta: event.delta })
    } else if (event.type === 'assistant_done') {
      this.post({ type: 'assistant_done', content: event.content })
    } else if (event.type === 'tool_start') {
      this.post({ type: 'tool', phase: 'start', name: event.name, detail: event.args })
    } else if (event.type === 'tool_result') {
      this.post({
        type: 'tool',
        phase: 'result',
        name: event.name,
        detail: event.result,
        outcome: event.outcome,
      })
    } else if (event.type === 'usage') {
      this.post({ type: 'usage', usage: event.usage })
    } else if (event.type === 'status') {
      this.post({ type: 'agent_status', message: event.message })
    } else if (event.type === 'paused') {
      this.post({ type: 'paused', rounds: event.rounds, reason: event.reason })
    } else if (event.type === 'error') {
      this.post({ type: 'error', message: event.message })
    }
  }

  private postError(err: unknown): void {
    let message = err instanceof Error ? err.message : String(err)
    if (/404|not found/i.test(message) && this.getConfig().provider.id === 'ollama') {
      const model = this.getConfig().model
      message = `Ollama 里没有模型 ${model}。终端执行：ollama pull ${model}`
    }
    this.post({ type: 'error', message })
  }

  /** Ollama 需要先探测本机模型是否就绪 */
  private async ensureProviderReady(): Promise<boolean> {
    const current = this.getConfig()
    if (current.provider.id !== 'ollama') return true
    const probe = await probeOllama(current.baseUrl, current.model)
    if (!probe.ok) {
      this.post({ type: 'error', message: probe.detail })
      return false
    }
    if (probe.model !== current.model) {
      await this.profiles.setModel('ollama', probe.model)
      this.agent = undefined
    }
    return true
  }

  private getHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.js')
    )
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.css')
    )
    const nonce = String(Date.now())

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src data: blob:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link href="${styleUri}" rel="stylesheet" />
  <title>Nock</title>
</head>
<body>
  <header class="top">
    <div class="brand">
      <svg class="brand-mark" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <path fill="currentColor" d="M8.3 3.8 1.9 12l6.4 8.2 1.85-1.45L5.4 12l4.75-6.75L8.3 3.8z"/>
        <path fill="currentColor" d="M15.7 3.8l-1.85 1.45L18.6 12l-4.75 6.75 1.85 1.45L22.1 12 15.7 3.8z"/>
        <path fill="currentColor" d="M12 6.6l1.05 3.55 3.55.85-3.55.85L12 17.4l-1.05-3.55-3.55-.85 3.55-.85L12 6.6z"/>
      </svg>
      <div>
        <strong>Nock</strong>
        <div class="meta" id="meta">正在接入模型…</div>
      </div>
    </div>
    <button type="button" class="ghost" id="btnClear" title="清空对话">清空</button>
  </header>
  <main id="messages" class="messages"></main>
  <div id="hitlHost" class="hitl-host" hidden></div>
  <footer class="composer-wrap">
    <div class="composer">
      <div class="attach-list" id="attachList" hidden></div>
      <textarea id="input" rows="1" placeholder="下指令：改代码、跑命令，或把截图拖进来…"></textarea>
      <div class="composer-bar">
        <div class="composer-left">
          <span class="mode-pill" id="modePill" title="点击切换模型服务。Agent 模式：可读仓库、改文件、跑命令">Agent</span>
          <button type="button" class="attach-btn" id="btnAttach" title="添加图片" aria-label="添加图片">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M21 15V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
              <path d="M8 13l3-3 4 4 2-2 3 3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
              <circle cx="9" cy="8" r="1.3" fill="currentColor"/>
            </svg>
          </button>
          <input type="file" id="fileImages" accept="image/*" multiple hidden />
        </div>
        <button type="button" class="send-btn" id="btnSend" aria-label="发送" title="发送">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 19V5M5 12l7-7 7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
    </div>
    <p class="composer-hint">Enter 发送 · Shift+Enter 换行 · 粘贴或拖入图片</p>
  </footer>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
  }
}

import * as fs from 'fs'
import * as path from 'path'
import * as vscode from 'vscode'
import { OpenCodexAgent } from './agent/openCodexAgent'
import { HitlBridge, type HitlRequest } from './agent/hitlBridge'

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

  constructor(private readonly context: vscode.ExtensionContext) {
    context.subscriptions.push(
      vscode.window.tabGroups.onDidChangeTabs(e => {
        void this.interceptDroppedImages(e)
      }),
      vscode.workspace.onDidCreateFiles(e => {
        void this.interceptCreatedImages(e)
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('codepilot') || e.affectsConfiguration('opencodex')) {
          this.agent = undefined
          this.postStatus()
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
      } else if (msg?.type === 'read_images') {
        await this.readDroppedImages(Array.isArray(msg.uris) ? msg.uris : [])
      }
    })
  }

  private post(payload: unknown): void {
    void this.view?.webview.postMessage(payload)
    void this.panel?.webview.postMessage(payload)
  }

  private readWorkspaceEnvKey(): string {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) return ''
    try {
      const envPath = path.join(folder.uri.fsPath, '.env')
      if (!fs.existsSync(envPath)) return ''
      const text = fs.readFileSync(envPath, 'utf-8')
      for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        const m = line.match(/^(?:DEEPSEEK_API_KEY|OPENAI_API_KEY|CODEPILOT_API_KEY)\s*=\s*(.*)$/)
        if (!m) continue
        let v = m[1].trim()
        if (
          (v.startsWith('"') && v.endsWith('"')) ||
          (v.startsWith("'") && v.endsWith("'"))
        ) {
          v = v.slice(1, -1)
        } else {
          const hash = v.search(/\s+#/)
          if (hash >= 0) v = v.slice(0, hash).trim()
        }
        return v
      }
    } catch {
      /* ignore */
    }
    return ''
  }

  private getConfig() {
    const cfg = vscode.workspace.getConfiguration('codepilot')
    const legacy = vscode.workspace.getConfiguration('opencodex')
    const pick = (key: string, fallback = '') =>
      cfg.get<string>(key)?.trim() || legacy.get<string>(key)?.trim() || fallback
    const apiKey =
      pick('apiKey') ||
      process.env.DEEPSEEK_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.CODEPILOT_API_KEY ||
      this.readWorkspaceEnvKey() ||
      ''
    return {
      apiKey,
      model: pick('model', 'deepseek-chat'),
      baseUrl: pick('baseUrl', 'https://api.deepseek.com/v1'),
      skillsDir: pick('skillsDir', '.dw/skills'),
    }
  }

  private ensureAgent(): OpenCodexAgent {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) {
      throw new Error('请先打开一个工作区文件夹')
    }
    const config = this.getConfig()
    if (!config.apiKey) {
      throw new Error('请先在设置中配置 codepilot.apiKey')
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

  private providerLabel(baseUrl: string): string {
    const u = (baseUrl || '').toLowerCase()
    if (u.includes('deepseek')) return 'DeepSeek'
    if (u.includes('openai.com')) return 'OpenAI'
    if (u.includes('openrouter')) return 'OpenRouter'
    if (u.includes('siliconflow') || u.includes('siliconflow.cn')) return 'SiliconFlow'
    if (u.includes('dashscope') || u.includes('aliyuncs')) return 'Qwen'
    if (u.includes('groq')) return 'Groq'
    if (u.includes('moonshot') || u.includes('kimi')) return 'Kimi'
    return 'API'
  }

  private postStatus(): void {
    const config = this.getConfig()
    const provider = this.providerLabel(config.baseUrl)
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
        event => {
          if (event.type === 'assistant_delta') {
            this.post({ type: 'assistant_delta', delta: event.delta })
          } else if (event.type === 'assistant_done') {
            this.post({ type: 'assistant_done', content: event.content })
          } else if (event.type === 'tool_start') {
            this.post({
              type: 'tool',
              phase: 'start',
              name: event.name,
              detail: event.args,
            })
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
          } else if (event.type === 'error') {
            this.post({ type: 'error', message: event.message })
          }
        },
        pics
      )
    } catch (err) {
      this.post({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      this.busy = false
      this.post({ type: 'busy', value: false })
    }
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
          <span class="mode-pill" title="Agent 模式：可读仓库、改文件、跑命令">Agent</span>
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

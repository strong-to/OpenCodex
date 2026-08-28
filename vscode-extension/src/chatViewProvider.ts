import * as fs from 'fs'
import * as path from 'path'
import * as vscode from 'vscode'
import { OpenCodexAgent } from './agent/openCodexAgent'
import { HitlBridge, type HitlRequest } from './agent/hitlBridge'

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'opencodex.chatView'

  private view?: vscode.WebviewView
  private agent?: OpenCodexAgent
  private hitl?: HitlBridge
  private busy = false

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this.view = webviewView
    const { webview } = webviewView
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    }
    webview.html = this.getHtml(webview)

    webview.onDidReceiveMessage(async msg => {
      if (msg?.type === 'chat') {
        await this.handleChat(String(msg.text || ''))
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
      }
    })
  }

  open(): void {
    void vscode.commands.executeCommand('opencodex.chatView.focus')
  }

  clear(): void {
    this.agent?.clearHistory()
    this.post({ type: 'cleared' })
  }

  private post(payload: unknown): void {
    void this.view?.webview.postMessage(payload)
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
        const m = line.match(/^DEEPSEEK_API_KEY\s*=\s*(.*)$/)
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
    const cfg = vscode.workspace.getConfiguration('opencodex')
    const apiKey =
      cfg.get<string>('apiKey')?.trim() ||
      process.env.DEEPSEEK_API_KEY ||
      this.readWorkspaceEnvKey() ||
      ''
    return {
      apiKey,
      model: cfg.get<string>('model') || 'deepseek-chat',
      baseUrl: cfg.get<string>('baseUrl') || 'https://api.deepseek.com/v1',
      skillsDir: cfg.get<string>('skillsDir') || '.dw/skills',
    }
  }

  private ensureAgent(): OpenCodexAgent {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) {
      throw new Error('请先打开一个工作区文件夹')
    }
    const config = this.getConfig()
    if (!config.apiKey) {
      throw new Error('请先在设置中配置 opencodex.apiKey，或设置环境变量 DEEPSEEK_API_KEY')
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

  private postStatus(): void {
    try {
      const agent = this.agent ?? this.ensureAgent()
      this.post({
        type: 'status',
        skills: agent.getSkillNames(),
        model: this.getConfig().model,
      })
    } catch (err) {
      this.post({
        type: 'status',
        skills: [],
        model: this.getConfig().model,
        error: err instanceof Error ? err.message : String(err),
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
        preserveFocus: false,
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

  private async handleChat(text: string): Promise<void> {
    const message = text.trim()
    if (!message || this.busy) return
    this.busy = true
    this.post({ type: 'user', text: message })
    this.post({ type: 'busy', value: true })

    try {
      const agent = this.agent ?? this.ensureAgent()
      await agent.run(message, event => {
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
        } else if (event.type === 'status') {
          this.post({ type: 'agent_status', message: event.message })
        } else if (event.type === 'error') {
          this.post({ type: 'error', message: event.message })
        }
      })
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
    content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link href="${styleUri}" rel="stylesheet" />
  <title>OpenCodex</title>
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
        <strong>OpenCodex</strong>
        <div class="meta" id="meta">连接中…</div>
      </div>
    </div>
    <button type="button" class="ghost" id="btnClear" title="清空对话">清空</button>
  </header>
  <main id="messages" class="messages"></main>
  <div id="hitlHost" class="hitl-host" hidden></div>
  <footer class="composer-wrap">
    <div class="composer">
      <textarea id="input" rows="1" placeholder="描述任务，Enter 发送…"></textarea>
      <div class="composer-bar">
        <span class="mode-pill" title="Agent 可改文件、跑命令">Agent</span>
        <button type="button" class="send-btn" id="btnSend" aria-label="发送" title="发送">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 19V5M5 12l7-7 7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>
    </div>
    <p class="composer-hint">Enter 发送 · Shift+Enter 换行</p>
  </footer>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
  }
}

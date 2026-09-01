/**
 * Deep Agent Web API Server
 * 提供聊天流式、Skill、沙箱文件、搜索、Demo、HITL 接口，并托管前端静态页
 */

import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { createDWAgent, type DWAgent } from './agent.js'
import { TavilySearch } from './tools/tavily-search.js'
import { runBasicDemo, runSearchDemo, runMultiAgentDemo } from './demos/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 3000)
const publicDir = path.resolve(process.cwd(), 'public')

const app = express()
app.use(cors())
app.use(express.json({ limit: '12mb' }))

const downloadsDir = path.join(publicDir, 'downloads')

function latestVsixPath(): string | null {
  const stable =
    [path.join(downloadsDir, 'nock.vsix'), path.join(downloadsDir, 'codepilot.vsix')].find(p =>
      fs.existsSync(p)
    ) || ''
  if (stable) return stable
  if (!fs.existsSync(downloadsDir)) return null
  const files = fs
    .readdirSync(downloadsDir)
    .filter(name => name.endsWith('.vsix'))
    .sort()
  return files.length ? path.join(downloadsDir, files[files.length - 1]) : null
}

app.get(['/downloads/nock.vsix', '/downloads/codepilot.vsix'], (req, res) => {
  const file = latestVsixPath()
  if (!file) {
    res.status(404).type('text/plain').send('插件包尚未上传，请稍后再试')
    return
  }
  const name = req.path.endsWith('codepilot.vsix') ? 'codepilot.vsix' : 'nock.vsix'
  res.download(file, name)
})

app.use(express.static(publicDir))

let agent: DWAgent | null = null
let initError: string | null = null

/** HITL：等待前端确认的挂起 Promise */
let pendingHitl: {
  id: string
  description: string
  resolve: (approved: boolean) => void
  meta?: Record<string, unknown>
} | null = null

function sseWrite(res: express.Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

async function webConfirmFn(
  operationDesc: string,
  meta?: {
    kind?: string
    filename?: string
    preview?: string
    sandboxPath?: string
    absolutePath?: string
    outputDir?: string
    pathSafe?: boolean
  }
): Promise<boolean> {
  return new Promise(resolve => {
    const id = `hitl_${Date.now()}`
    pendingHitl = {
      id,
      description: operationDesc,
      meta: meta as Record<string, unknown> | undefined,
      resolve: approved => {
        pendingHitl = null
        resolve(approved)
      },
    }
    setTimeout(() => {
      if (pendingHitl?.id === id) {
        pendingHitl = null
        resolve(false)
      }
    }, 120_000)
  })
}

async function ensureAgent(): Promise<DWAgent> {
  if (agent) return agent
  if (initError) throw new Error(initError)

  agent = await createDWAgent({
    name: 'Nock (DeepSeek)',

    skillsDir: '.dw/skills',
    sandbox: {
      workspacePath: process.cwd(),
      outputDir: 'output',
      verbose: true,
    },
    hitl: {
      enabled: true,
      autoApprove: false,
      confirmFileWrites: true,
      confirmFn: webConfirmFn,
    },
    systemPrompt: `
你是 Nock，一个专业的前端 + AI 全栈智能体，由 DeepSeek 驱动。
你擅长：
- TypeScript / Vue3 / React 开发
- Java / Spring Boot / Python 开发
- LangChain / Deep Agent AI 应用开发
- 代码审查和架构设计
- 技术文档生成
请用中文回复。改已有文件请用 apply_patch，新建文件才用 write_file。改代码前先 grep。
`,
  })

  // 确保 HITL confirmFn 已绑定（create 后也可再设）
  agent.setHitlConfig({ confirmFn: webConfirmFn, confirmFileWrites: true })
  return agent
}

// ── Status ──────────────────────────────────────────────
app.get('/api/status', async (_req, res) => {
  try {
    const a = await ensureAgent()
    res.json({
      ok: true,
      name: a.getName(),
      model: a.getModel(),
      skillsCount: a.getSkills().length,
      hasTavily: Boolean(process.env.TAVILY_API_KEY),
      pendingHitl: pendingHitl
        ? { id: pendingHitl.id, description: pendingHitl.description }
        : null,
    })
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    })
  }
})

// ── Skills ──────────────────────────────────────────────
app.get('/api/skills', async (_req, res) => {
  try {
    const a = await ensureAgent()
    res.json({
      skills: a.getSkills().map(s => ({
        name: s.name,
        fileName: s.fileName,
        description: s.description,
      })),
    })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.get('/api/skills/:fileName', async (req, res) => {
  try {
    const a = await ensureAgent()
    const skill = a.getSkills().find(s => s.fileName === req.params.fileName)
    if (!skill) {
      res.status(404).json({ error: 'Skill 不存在' })
      return
    }
    res.json(skill)
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

// ── Chat stream (SSE) ───────────────────────────────────
app.post('/api/chat/stream', async (req, res) => {
  const rawImages = Array.isArray(req.body?.images) ? req.body.images : []
  const images = rawImages
    .slice(0, 4)
    .map((img: { mime?: string; data?: string; name?: string }) => ({
      mime: String(img?.mime || 'image/jpeg'),
      data: String(img?.data || '').replace(/^data:[^;]+;base64,/, ''),
      name: String(img?.name || 'image'),
    }))
    .filter((img: { mime: string; data: string }) => img.data && /^image\//.test(img.mime))
  const message = String(req.body?.message ?? '').trim() || (images.length ? '请看图' : '')
  if (!message) {
    res.status(400).json({ error: 'message 不能为空' })
    return
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders?.()

  // 把 HITL 事件推到当前 SSE：包装 confirmFn
  const originalResolve = pendingHitl?.resolve
  void originalResolve

  const confirmWithSse = async (
    operationDesc: string,
    meta?: {
      kind?: string
      filename?: string
      preview?: string
      sandboxPath?: string
      absolutePath?: string
      outputDir?: string
      pathSafe?: boolean
    }
  ): Promise<boolean> => {
    return new Promise(resolve => {
      const id = `hitl_${Date.now()}`
      pendingHitl = {
        id,
        description: operationDesc,
        meta: meta as Record<string, unknown> | undefined,
        resolve: approved => {
          pendingHitl = null
          resolve(approved)
        },
      }
      sseWrite(res, 'hitl', {
        id,
        description: operationDesc,
        kind: meta?.kind || 'risk',
        filename: meta?.filename,
        preview: meta?.preview,
        sandboxPath: meta?.sandboxPath,
        absolutePath: meta?.absolutePath,
        outputDir: meta?.outputDir,
        pathSafe: meta?.pathSafe,
      })
      setTimeout(() => {
        if (pendingHitl?.id === id) {
          pendingHitl = null
          resolve(false)
          sseWrite(res, 'hitl_timeout', { id })
        }
      }, 120_000)
    })
  }

  try {
    const a = await ensureAgent()
    a.setHitlConfig({ confirmFn: confirmWithSse, confirmFileWrites: true })

    sseWrite(res, 'start', { message })

    const result = await a.invokeStream(
      message,
      delta => {
        sseWrite(res, 'chunk', { delta })
      },
      images,
      event => {
        if (event.type === 'tool_start') {
          sseWrite(res, 'tool', { phase: 'start', name: event.name, args: event.args })
        } else if (event.type === 'tool_result') {
          sseWrite(res, 'tool', { phase: 'result', name: event.name, result: event.result })
        } else if (event.type === 'usage') {
          sseWrite(res, 'usage', event.usage)
        } else if (event.type === 'status') {
          sseWrite(res, 'status', { message: event.message })
        }
      }
    )

    sseWrite(res, 'done', {
      content: result.content,
      filesWritten: result.filesWritten,
      usage: result.usage,
    })
    if (result.filesWritten.length) {
      sseWrite(res, 'sandbox', {
        action: 'written',
        files: result.filesWritten,
      })
    }
  } catch (err) {
    sseWrite(res, 'error', {
      error: err instanceof Error ? err.message : String(err),
    })
  } finally {
    // 恢复默认 Web confirmFn
    try {
      const a = agent
      a?.setHitlConfig({ confirmFn: webConfirmFn, confirmFileWrites: true })
    } catch {
      /* ignore */
    }
    res.end()
  }
})

app.post('/api/chat/clear', async (_req, res) => {
  try {
    const a = await ensureAgent()
    a.clearHistory()
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/chat/history', async (req, res) => {
  try {
    const a = await ensureAgent()
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : []
    const normalized = messages
      .filter((m: { role?: string; content?: string }) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .map((m: { role: 'user' | 'assistant'; content: string }) => ({
        role: m.role,
        content: m.content,
      }))
    a.setHistory(normalized)
    res.json({ ok: true, count: normalized.length })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.get('/api/chat/history', async (_req, res) => {
  try {
    const a = await ensureAgent()
    res.json({ messages: a.getHistory() })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

// ── HITL respond ────────────────────────────────────────
app.post('/api/hitl/respond', (req, res) => {
  const { id, approved } = req.body ?? {}
  if (!pendingHitl) {
    res.status(404).json({ error: '当前没有待确认的 HITL 请求' })
    return
  }
  if (id && pendingHitl.id !== id) {
    res.status(400).json({ error: 'HITL id 不匹配' })
    return
  }
  const resolve = pendingHitl.resolve
  pendingHitl = null
  resolve(Boolean(approved))
  res.json({ ok: true, approved: Boolean(approved) })
})

// ── Files ───────────────────────────────────────────────
app.get('/api/files', async (_req, res) => {
  try {
    const a = await ensureAgent()
    const sandbox = a.getSandbox()
    res.json({ files: sandbox?.listFiles() ?? [] })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete(/^\/api\/files\/(.+)/, async (req, res) => {
  try {
    const a = await ensureAgent()
    const sandbox = a.getSandbox()
    const filename = decodeURIComponent(req.params[0] ?? '')
    if (!filename || !sandbox) {
      res.status(404).json({ error: '文件不存在' })
      return
    }
    const ok = sandbox.deleteFile(filename)
    if (!ok) {
      res.status(404).json({ error: '文件不存在或路径不安全' })
      return
    }
    res.json({ ok: true, filename })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.get(/^\/api\/files\/(.+)/, async (req, res) => {
  try {
    const a = await ensureAgent()
    const sandbox = a.getSandbox()
    const filename = decodeURIComponent(req.params[0] ?? '')
    if (!filename || !sandbox) {
      res.status(404).json({ error: '文件不存在' })
      return
    }
    const content = sandbox.readFile(filename)
    if (content === null) {
      res.status(404).json({ error: '文件不存在或路径不安全' })
      return
    }
    res.json({ filename, content })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

// ── Search ──────────────────────────────────────────────
app.post('/api/search', async (req, res) => {
  const query = String(req.body?.query ?? '').trim()
  const maxResults = Number(req.body?.maxResults ?? 5)

  if (!query) {
    res.status(400).json({ error: 'query 不能为空' })
    return
  }
  if (!process.env.TAVILY_API_KEY) {
    res.status(400).json({ error: '缺少 TAVILY_API_KEY' })
    return
  }

  try {
    const search = new TavilySearch(process.env.TAVILY_API_KEY)
    const results = await search.search(query, maxResults)
    res.json({ query, results })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

// ── Demos ───────────────────────────────────────────────
app.post('/api/demo/basic', async (req, res) => {
  try {
    const poems = Array.isArray(req.body?.poems) ? req.body.poems : undefined
    const result = await runBasicDemo({ poems })
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/demo/search', async (req, res) => {
  try {
    const query = req.body?.query ? String(req.body.query) : undefined
    const result = await runSearchDemo({ query })
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/demo/multi', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders?.()

  try {
    const reportTitle = req.body?.reportTitle ? String(req.body.reportTitle) : undefined
    const result = await runMultiAgentDemo({
      reportTitle,
      onProgress: event => sseWrite(res, 'progress', event),
    })
    sseWrite(res, 'done', result)
  } catch (err) {
    sseWrite(res, 'error', {
      error: err instanceof Error ? err.message : String(err),
    })
  } finally {
    res.end()
  }
})

// SPA fallback：带扩展名的路径（如 .vsix）不要回退成首页
app.get('*', (req, res) => {
  if (path.extname(req.path)) {
    res.status(404).type('text/plain').send('Not found')
    return
  }
  res.sendFile(path.join(publicDir, 'index.html'))
})

async function start() {
  try {
    await ensureAgent()
    console.log(`\n✅ Agent 已就绪`)
  } catch (err) {
    initError = err instanceof Error ? err.message : String(err)
    console.error(`\n⚠️  Agent 初始化失败：${initError}`)
    console.error('   服务仍会启动，但 API 可能不可用，请检查 .env\n')
  }

  const server = app.listen(PORT, () => {
    console.log(`\n Nock Web 工作台：http://localhost:${PORT}`)
    console.log(` 静态目录：${publicDir}\n`)
  })

  // 端口被占用时优雅退出，避免进程崩溃
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n⚠️  端口 ${PORT} 已被占用，服务可能已在运行。`)
      console.error(`   若需启动新实例，请用其他端口：PORT=3001 npm run web\n`)
      process.exit(0)
    }
    throw err
  })
}

start().catch(console.error)

import * as vscode from 'vscode'
import * as path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import type { HitlRequestFn } from './hitlBridge'
import { applySearchReplace } from '../core/applyPatch'
import { grepWorkspace } from '../core/grepWorkspace'
import { DIAGNOSTICS_TOOL, SHARED_TOOL_DEFINITIONS } from '../core/toolDefs'

export interface OutcomeError {
  file: string
  line?: number
  column?: number
  message: string
}

export interface ToolOutcome {
  urls: string[]
  errors: OutcomeError[]
  filesWritten: string[]
  exitCode: number | null
  running?: boolean
  pid?: number
  title: string
}

export const TOOL_DEFINITIONS = [...SHARED_TOOL_DEFINITIONS, DIAGNOSTICS_TOOL]

const LONG_RUNNING_RE =
  /(^|\s)((npm|pnpm|yarn|bun)(\s+run)?\s+(dev|start|web|serve)|node\s+[^\n]*server|nodemon\b|vite\b|next\s+dev|tsx\s+watch|webpack-dev-server)\b/i

const READY_RE =
  /https?:\/\/[^\s]+|listening|ready in|compiled|started|Local:\s|localhost:\d+|127\.0\.0\.1:\d+/i

const backgroundJobs = new Map<
  number,
  { command: string; child: ChildProcess; startedAt: number; log: string }
>()

export function lastToolOutcome(): ToolOutcome | undefined {
  return latestOutcome
}

let latestOutcome: ToolOutcome | undefined

function takeOutcome(): ToolOutcome | undefined {
  return latestOutcome
}

function setOutcome(o: ToolOutcome): ToolOutcome {
  latestOutcome = o
  return o
}

function getWorkspaceRoot(): string {
  const folder = vscode.workspace.workspaceFolders?.[0]
  if (!folder) {
    throw new Error('请先打开一个工作区文件夹')
  }
  return folder.uri.fsPath
}

function resolveInWorkspace(relPath: string): string {
  const root = getWorkspaceRoot()
  const resolved = path.resolve(root, relPath)
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new Error(`路径越界，拒绝访问：${relPath}`)
  }
  return resolved
}

function toRel(abs: string): string {
  const root = getWorkspaceRoot()
  const rel = path.relative(root, abs)
  return rel && !rel.startsWith('..') ? rel : abs
}

export function parseUrls(text: string): string[] {
  const urls = new Set<string>()
  const re =
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/[^\s"'<>]*)?/gi
  for (const m of text.matchAll(re)) {
    urls.add(m[0].replace(/[),.;]+$/, '').replace(/\/$/, '') || m[0])
  }
  const portRe = /(?:listening on|listening at|port|PORT)[:\s]+(\d{2,5})\b/gi
  for (const m of text.matchAll(portRe)) {
    urls.add(`http://localhost:${m[1]}`)
  }
  const localRe = /localhost:(\d{2,5})\b/gi
  for (const m of text.matchAll(localRe)) {
    urls.add(`http://localhost:${m[1]}`)
  }
  return [...urls]
}

export function parseErrorLocations(text: string): OutcomeError[] {
  const seen = new Set<string>()
  const errors: OutcomeError[] = []

  const push = (file: string, line: number | undefined, column: number | undefined, message: string) => {
    const cleanFile = file.replace(/\\/g, '/').replace(/^\.\//, '')
    const key = `${cleanFile}:${line ?? ''}:${message.slice(0, 80)}`
    if (seen.has(key)) return
    seen.add(key)
    errors.push({
      file: cleanFile,
      line,
      column,
      message: message.replace(/\s+/g, ' ').trim().slice(0, 200),
    })
  }

  const tsParen = /(?:^|\n)([^\s:()]+?\.[A-Za-z0-9]+)\((\d+),(\d+)\):\s*(error[^\n]*)/gi
  for (const m of text.matchAll(tsParen)) {
    push(m[1], Number(m[2]), Number(m[3]), m[4])
  }

  const colon = /(?:^|\n)([^\s:]+?\.[A-Za-z0-9]+):(\d+):(\d+)[:\s]+([^\n]+)/gi
  for (const m of text.matchAll(colon)) {
    push(m[1], Number(m[2]), Number(m[3]), m[4])
  }

  const atStack = /(?:^|\n)\s*at\s+[^\n]*\(([^)]+\.[A-Za-z0-9]+):(\d+):(\d+)\)/gi
  for (const m of text.matchAll(atStack)) {
    push(toRel(m[1]), Number(m[2]), Number(m[3]), '堆栈位置')
  }

  return errors.slice(0, 12)
}

function formatDigest(outcome: ToolOutcome, extra?: string): string {
  const lines: string[] = ['', '【必须告诉用户的结论】']
  if (outcome.running && outcome.pid) {
    lines.push(`- 状态：已在后台运行（PID ${outcome.pid}）`)
  } else if (outcome.exitCode !== null) {
    lines.push(`- 状态：${outcome.exitCode === 0 ? '成功' : '失败'}（exit code ${outcome.exitCode}）`)
  }
  if (outcome.urls.length) {
    lines.push(`- 打开地址：${outcome.urls.join(' 、 ')}`)
  }
  if (outcome.filesWritten.length) {
    lines.push(`- 已写入：${outcome.filesWritten.join(' 、 ')}`)
  }
  if (outcome.errors.length) {
    for (const err of outcome.errors.slice(0, 8)) {
      const loc = err.line ? `${err.file}:${err.line}` : err.file
      lines.push(`- 错误位置：${loc} — ${err.message}`)
    }
  }
  if (extra) lines.push(extra)
  if (lines.length === 2) {
    lines.push('- 无额外摘要，请根据上方输出提炼结果告诉用户。')
  }
  return lines.join('\n')
}

async function listFiles(dirRel = '.'): Promise<string> {
  const root = getWorkspaceRoot()
  const abs = resolveInWorkspace(dirRel)
  const uri = vscode.Uri.file(abs)
  const entries = await vscode.workspace.fs.readDirectory(uri)
  const lines = entries.slice(0, 200).map(([name, type]) => {
    const kind = type === vscode.FileType.Directory ? 'dir' : 'file'
    const rel = path.relative(root, path.join(abs, name)) || name
    return `${kind}\t${rel}`
  })
  return lines.join('\n') || '(空目录)'
}

async function readFile(relPath: string): Promise<string> {
  const abs = resolveInWorkspace(relPath)
  const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(abs))
  const text = Buffer.from(bytes).toString('utf-8')
  if (text.length > 80_000) {
    return text.slice(0, 80_000) + '\n\n…(内容过长已截断)'
  }
  return text
}

async function readFileRaw(relPath: string): Promise<string> {
  const abs = resolveInWorkspace(relPath)
  const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(abs))
  return Buffer.from(bytes).toString('utf-8')
}

function collectDiagnostics(filterAbs?: string): OutcomeError[] {
  const all = vscode.languages.getDiagnostics()
  const errors: OutcomeError[] = []
  for (const [uri, diags] of all) {
    if (filterAbs && path.normalize(uri.fsPath) !== path.normalize(filterAbs)) continue
    for (const d of diags) {
      if (d.severity !== vscode.DiagnosticSeverity.Error && d.severity !== vscode.DiagnosticSeverity.Warning) {
        continue
      }
      const sev = d.severity === vscode.DiagnosticSeverity.Error ? 'error' : 'warning'
      errors.push({
        file: toRel(uri.fsPath),
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
        message: `${sev} ${d.message}`,
      })
    }
  }
  return errors.slice(0, 30)
}

async function formatDiagnostics(filterRel?: string): Promise<string> {
  const abs = filterRel ? resolveInWorkspace(filterRel) : undefined
  const errors = collectDiagnostics(abs)
  setOutcome({
    urls: [],
    errors,
    filesWritten: [],
    exitCode: null,
    title: errors.length ? `发现 ${errors.length} 条诊断` : '当前无诊断',
  })
  if (!errors.length) {
    return filterRel ? `${filterRel} 当前没有错误或警告。` : '工作区当前没有错误或警告。'
  }
  const body = errors
    .map(e => `${e.message}\n  位置：${e.file}${e.line ? `:${e.line}` : ''}`)
    .join('\n')
  return `诊断（共 ${errors.length} 条）：\n${body}${formatDigest(latestOutcome!)}`
}

async function writeFile(
  relPath: string,
  content: string,
  requestHitl: HitlRequestFn
): Promise<string> {
  const abs = resolveInWorkspace(relPath)
  const approved = await requestHitl({
    kind: 'write_file',
    title: '写入文件？',
    detail: relPath,
    description: `将修改工作区文件：${relPath}`,
    preview: content.slice(0, 2000),
  })
  if (!approved) {
    return '用户跳过了此次文件写入。'
  }

  const uri = vscode.Uri.file(abs)
  const dir = path.dirname(abs)
  await vscode.workspace.fs.createDirectory(vscode.Uri.file(dir))
  await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf-8'))

  const doc = await vscode.workspace.openTextDocument(uri)
  await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true })

  await new Promise(r => setTimeout(r, 450))
  const errors = collectDiagnostics(abs)
  const outcome = setOutcome({
    urls: [],
    errors,
    filesWritten: [relPath],
    exitCode: 0,
    title: `已写入 ${relPath}`,
  })

  const diagNote = errors.length
    ? `\n该文件当前诊断：\n${errors.map(e => `- ${e.file}:${e.line} ${e.message}`).join('\n')}`
    : '\n该文件当前无诊断错误。'

  return `已写入文件：${relPath}${diagNote}${formatDigest(outcome)}`
}

async function applyPatch(
  relPath: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
  requestHitl: HitlRequestFn
): Promise<string> {
  const abs = resolveInWorkspace(relPath)
  const original = await readFileRaw(relPath)
  const next = applySearchReplace(original, oldString, newString, replaceAll)
  if (next === original) return `文件未变化：${relPath}`

  const approved = await requestHitl({
    kind: 'write_file',
    title: '应用补丁？',
    detail: relPath,
    description: `将修改工作区文件：${relPath}`,
    preview: `--- old\n${oldString.slice(0, 900)}\n+++ new\n${newString.slice(0, 900)}`,
  })
  if (!approved) return '用户跳过了此次补丁。'

  const uri = vscode.Uri.file(abs)
  await vscode.workspace.fs.writeFile(uri, Buffer.from(next, 'utf-8'))
  const doc = await vscode.workspace.openTextDocument(uri)
  await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true })
  await new Promise(r => setTimeout(r, 450))
  const errors = collectDiagnostics(abs)
  const outcome = setOutcome({
    urls: [],
    errors,
    filesWritten: [relPath],
    exitCode: 0,
    title: `已补丁 ${relPath}`,
  })
  const diagNote = errors.length
    ? `\n该文件当前诊断：\n${errors.map(e => `- ${e.file}:${e.line} ${e.message}`).join('\n')}`
    : '\n该文件当前无诊断错误。'
  return `已 apply_patch：${relPath}${diagNote}${formatDigest(outcome)}`
}

function looksLongRunning(command: string): boolean {
  return LONG_RUNNING_RE.test(command.trim())
}

function runCommand(command: string, requestHitl: HitlRequestFn): Promise<string> {
  return new Promise(async resolve => {
    const approved = await requestHitl({
      kind: 'run_command',
      title: '运行终端命令？',
      detail: command,
      description: `⚠️ 将在工作区根目录执行：${command}`,
    })
    if (!approved) {
      resolve('用户跳过了此次命令执行。')
      return
    }

    const cwd = getWorkspaceRoot()
    const child = spawn(command, {
      cwd,
      shell: true,
      env: process.env,
      detached: false,
    })

    let stdout = ''
    let stderr = ''
    const max = 12_000
    let settled = false
    const background = looksLongRunning(command)

    const finish = (text: string) => {
      if (settled) return
      settled = true
      resolve(text)
    }

    const snapshot = () => {
      const log = `${stdout}\n${stderr}`
      const urls = parseUrls(log)
      const errors = parseErrorLocations(log)
      return { log, urls, errors }
    }

    child.stdout?.on('data', (buf: Buffer) => {
      if (stdout.length < max) stdout += buf.toString()
      if (background && !settled && READY_RE.test(stdout + stderr)) {
        promoteBackground(child, command, snapshot, finish)
      }
    })
    child.stderr?.on('data', (buf: Buffer) => {
      if (stderr.length < max) stderr += buf.toString()
      if (background && !settled && READY_RE.test(stdout + stderr)) {
        promoteBackground(child, command, snapshot, finish)
      }
    })
    child.on('error', err => {
      const outcome = setOutcome({
        urls: [],
        errors: [],
        filesWritten: [],
        exitCode: 1,
        title: '命令启动失败',
      })
      finish(`命令启动失败：${err.message}${formatDigest(outcome)}`)
    })
    child.on('close', code => {
      if (settled) return
      const { log, urls, errors } = snapshot()
      const outcome = setOutcome({
        urls,
        errors,
        filesWritten: [],
        exitCode: code ?? 1,
        title: code === 0 ? '命令完成' : '命令失败',
      })
      const out = [
        `exit code: ${code ?? 'null'}`,
        stdout ? `stdout:\n${stdout}` : '',
        stderr ? `stderr:\n${stderr}` : '',
      ]
        .filter(Boolean)
        .join('\n\n')
      finish((out.slice(0, max) || '(无输出)') + formatDigest(outcome, log.includes('EADDRINUSE') ? '- 端口已被占用，请告诉用户已有服务或换端口。' : undefined))
    })

    const waitMs = background ? 10_000 : 90_000
    setTimeout(() => {
      if (settled) return
      if (background && child.exitCode === null) {
        promoteBackground(child, command, snapshot, finish)
        return
      }
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      const { urls, errors } = snapshot()
      const outcome = setOutcome({
        urls,
        errors,
        filesWritten: [],
        exitCode: null,
        title: '命令超时',
      })
      finish(`命令超时（${Math.round(waitMs / 1000)}s），已尝试终止。\n${stdout}\n${stderr}${formatDigest(outcome)}`)
    }, waitMs)
  })
}

function promoteBackground(
  child: ChildProcess,
  command: string,
  snapshot: () => { log: string; urls: string[]; errors: OutcomeError[] },
  finish: (text: string) => void
): void {
  const pid = child.pid
  if (!pid) {
    const { log, urls, errors } = snapshot()
    const outcome = setOutcome({
      urls,
      errors,
      filesWritten: [],
      exitCode: null,
      running: true,
      title: urls.length ? '服务已启动' : '进程已在后台运行',
    })
    finish(`长驻进程已放到后台，但未拿到 PID。\n${log.slice(0, 4000)}${formatDigest(outcome)}`)
    return
  }
  const { log, urls, errors } = snapshot()
  backgroundJobs.set(pid, { command, child, startedAt: Date.now(), log })
  const outcome = setOutcome({
    urls,
    errors,
    filesWritten: [],
    exitCode: null,
    running: true,
    pid,
    title: urls.length ? `服务已启动` : '进程已在后台运行',
  })
  const urlLine = urls.length ? `打开地址：${urls.join(' 、 ')}` : '输出里还没出现明确 URL，请根据日志判断端口。'
  finish(
    [
      `开发/长驻进程已放到后台（PID ${pid}），不会阻塞后续操作。`,
      `命令：${command}`,
      urlLine,
      log.trim() ? `初期输出：\n${log.slice(0, 4000)}` : '暂无输出。',
      formatDigest(outcome),
    ].join('\n')
  )
}

export async function executeTool(
  name: string,
  argsJson: string,
  requestHitl: HitlRequestFn
): Promise<{ text: string; outcome?: ToolOutcome }> {
  let args: Record<string, unknown> = {}
  try {
    args = JSON.parse(argsJson || '{}')
  } catch {
    return { text: `工具参数不是合法 JSON：${argsJson}` }
  }

  latestOutcome = undefined
  try {
    switch (name) {
      case 'list_files':
        return { text: await listFiles(String(args.dir ?? '.')) }
      case 'read_file':
        return { text: await readFile(String(args.path ?? '')) }
      case 'grep':
        return {
          text: grepWorkspace(getWorkspaceRoot(), {
            pattern: String(args.pattern ?? ''),
            glob: args.glob ? String(args.glob) : undefined,
          }),
        }
      case 'apply_patch': {
        const text = await applyPatch(
          String(args.path ?? ''),
          String(args.old_string ?? ''),
          String(args.new_string ?? ''),
          Boolean(args.replace_all),
          requestHitl
        )
        return { text, outcome: takeOutcome() }
      }
      case 'write_file': {
        const text = await writeFile(String(args.path ?? ''), String(args.content ?? ''), requestHitl)
        return { text, outcome: takeOutcome() }
      }
      case 'run_command': {
        const text = await runCommand(String(args.command ?? ''), requestHitl)
        return { text, outcome: takeOutcome() }
      }
      case 'get_diagnostics': {
        const text = await formatDiagnostics(args.path ? String(args.path) : undefined)
        return { text, outcome: takeOutcome() }
      }
      default:
        return { text: `未知工具：${name}` }
    }
  } catch (err) {
    return { text: `工具执行失败：${err instanceof Error ? err.message : String(err)}` }
  }
}

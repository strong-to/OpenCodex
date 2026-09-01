import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { applySearchReplace } from './applyPatch.js'
import { grepWorkspace } from './grepWorkspace.js'
import { hitlFileWriteConfirm, type HitlConfig } from '../hitl.js'

export interface NodeToolContext {
  workspaceRoot: string
  hitl: HitlConfig
  filesWritten: string[]
}

function resolveInWorkspace(root: string, relPath: string): string {
  const resolved = path.resolve(root, relPath)
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new Error(`路径越界，拒绝访问：${relPath}`)
  }
  return resolved
}

function toRel(root: string, abs: string): string {
  const rel = path.relative(root, abs)
  return rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : abs
}

function listFiles(root: string, dirRel = '.'): string {
  const abs = resolveInWorkspace(root, dirRel)
  const entries = fs.readdirSync(abs, { withFileTypes: true })
  const lines = entries.slice(0, 200).map(entry => {
    const kind = entry.isDirectory() ? 'dir' : 'file'
    const rel = toRel(root, path.join(abs, entry.name))
    return `${kind}\t${rel}`
  })
  return lines.join('\n') || '(空目录)'
}

function readFile(root: string, relPath: string): string {
  const abs = resolveInWorkspace(root, relPath)
  const text = fs.readFileSync(abs, 'utf8')
  if (text.length > 80_000) {
    return text.slice(0, 80_000) + '\n\n…(内容过长已截断)'
  }
  return text
}

async function confirmWrite(
  ctx: NodeToolContext,
  relPath: string,
  preview: string
): Promise<boolean> {
  const abs = resolveInWorkspace(ctx.workspaceRoot, relPath)
  return hitlFileWriteConfirm(
    path.basename(relPath),
    preview,
    {
      sandboxPath: relPath,
      absolutePath: abs,
      outputDir: path.dirname(abs),
      pathSafe: true,
    },
    ctx.hitl
  )
}

async function writeFile(ctx: NodeToolContext, relPath: string, content: string): Promise<string> {
  const abs = resolveInWorkspace(ctx.workspaceRoot, relPath)
  const approved = await confirmWrite(ctx, relPath, content.slice(0, 2000))
  if (!approved) return '用户跳过了此次文件写入。'
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf8')
  ctx.filesWritten.push(relPath)
  return `已写入文件：${relPath}`
}

async function applyPatch(
  ctx: NodeToolContext,
  relPath: string,
  oldString: string,
  newString: string,
  replaceAll: boolean
): Promise<string> {
  const abs = resolveInWorkspace(ctx.workspaceRoot, relPath)
  if (!fs.existsSync(abs)) {
    throw new Error(`文件不存在：${relPath}。新建请用 write_file。`)
  }
  const original = fs.readFileSync(abs, 'utf8')
  const next = applySearchReplace(original, oldString, newString, replaceAll)
  if (next === original) return `文件未变化：${relPath}`
  const preview = `--- ${relPath}\n${oldString.slice(0, 900)}\n+++ ${relPath}\n${newString.slice(0, 900)}`
  const approved = await confirmWrite(ctx, relPath, preview)
  if (!approved) return '用户跳过了此次补丁。'
  fs.writeFileSync(abs, next, 'utf8')
  ctx.filesWritten.push(relPath)
  return `已 apply_patch：${relPath}`
}

async function confirmCommand(ctx: NodeToolContext, command: string): Promise<boolean> {
  const { hitl } = ctx
  if (hitl.enabled === false) return true
  if (hitl.autoApprove) return true
  if (!hitl.confirmFn) return true
  return hitl.confirmFn(`将在工作区执行命令：${command}`, {
    kind: 'risk',
    filename: command.slice(0, 80),
    preview: command,
  })
}

function runCommand(ctx: NodeToolContext, command: string): Promise<string> {
  return new Promise(async resolve => {
    const approved = await confirmCommand(ctx, command)
    if (!approved) {
      resolve('用户跳过了此次命令执行。')
      return
    }
    const child = spawn(command, {
      cwd: ctx.workspaceRoot,
      shell: true,
      env: process.env,
    })
    let stdout = ''
    let stderr = ''
    const max = 12_000
    let settled = false
    const finish = (text: string) => {
      if (settled) return
      settled = true
      resolve(text)
    }
    child.stdout?.on('data', (buf: Buffer) => {
      if (stdout.length < max) stdout += buf.toString()
    })
    child.stderr?.on('data', (buf: Buffer) => {
      if (stderr.length < max) stderr += buf.toString()
    })
    child.on('error', err => finish(`命令启动失败：${err.message}`))
    child.on('close', code => {
      const out = [
        `exit code: ${code ?? 'null'}`,
        stdout ? `stdout:\n${stdout}` : '',
        stderr ? `stderr:\n${stderr}` : '',
      ]
        .filter(Boolean)
        .join('\n\n')
      finish(out.slice(0, max) || '(无输出)')
    })
    setTimeout(() => {
      if (settled) return
      try {
        child.kill('SIGTERM')
      } catch {
        /* ignore */
      }
      finish(`命令超时（90s），已尝试终止。\n${stdout}\n${stderr}`)
    }, 90_000)
  })
}

export async function executeNodeTool(
  ctx: NodeToolContext,
  name: string,
  argsJson: string
): Promise<string> {
  let args: Record<string, unknown> = {}
  try {
    args = JSON.parse(argsJson || '{}')
  } catch {
    return `工具参数不是合法 JSON：${argsJson}`
  }
  try {
    switch (name) {
      case 'list_files':
        return listFiles(ctx.workspaceRoot, String(args.dir ?? '.'))
      case 'read_file':
        return readFile(ctx.workspaceRoot, String(args.path ?? ''))
      case 'grep':
        return grepWorkspace(ctx.workspaceRoot, {
          pattern: String(args.pattern ?? ''),
          glob: args.glob ? String(args.glob) : undefined,
        })
      case 'apply_patch':
        return applyPatch(
          ctx,
          String(args.path ?? ''),
          String(args.old_string ?? ''),
          String(args.new_string ?? ''),
          Boolean(args.replace_all)
        )
      case 'write_file':
        return writeFile(ctx, String(args.path ?? ''), String(args.content ?? ''))
      case 'run_command':
        return runCommand(ctx, String(args.command ?? ''))
      default:
        return `未知工具：${name}`
    }
  } catch (err) {
    return `工具执行失败：${err instanceof Error ? err.message : String(err)}`
  }
}

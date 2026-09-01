import fs from 'fs'
import path from 'path'

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'coverage',
  '.cursor',
  '.vscode',
  'downloads',
])

const SKIP_EXT = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.zip',
  '.vsix',
  '.woff',
  '.woff2',
  '.map',
])

export interface GrepHit {
  file: string
  line: number
  text: string
}

export interface GrepOptions {
  pattern: string
  glob?: string
  maxHits?: number
  maxFileBytes?: number
}

function globToRegExp(glob: string): RegExp | null {
  const trimmed = glob.trim()
  if (!trimmed || trimmed === '*' || trimmed === '*.*') return null
  const escaped = trimmed
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`${escaped}$`, 'i')
}

function walk(dir: string, root: string, files: string[], remain: { n: number }): void {
  if (remain.n <= 0) return
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (remain.n <= 0) return
    if (entry.name.startsWith('.') && entry.name !== '.dw' && entry.name !== '.env.example') continue
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(abs, root, files, remain)
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase()
      if (SKIP_EXT.has(ext)) continue
      files.push(abs)
      remain.n -= 1
    }
  }
}

/**
 * 在工作区里按正则搜文本，返回 file:line:text。
 */
export function grepWorkspace(root: string, options: GrepOptions): string {
  const maxHits = options.maxHits ?? 60
  const maxFileBytes = options.maxFileBytes ?? 400_000
  let regex: RegExp
  try {
    regex = new RegExp(options.pattern, 'i')
  } catch {
    throw new Error(`非法正则：${options.pattern}`)
  }
  const nameFilter = options.glob ? globToRegExp(options.glob) : null
  const files: string[] = []
  walk(path.resolve(root), path.resolve(root), files, { n: 2500 })

  const hits: GrepHit[] = []
  for (const abs of files) {
    if (hits.length >= maxHits) break
    const rel = path.relative(root, abs).replace(/\\/g, '/')
    if (nameFilter && !nameFilter.test(rel) && !nameFilter.test(path.basename(abs))) continue
    let stat: fs.Stats
    try {
      stat = fs.statSync(abs)
    } catch {
      continue
    }
    if (stat.size > maxFileBytes) continue
    let text: string
    try {
      text = fs.readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (hits.length >= maxHits) break
      if (regex.test(lines[i])) {
        hits.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 240) })
      }
    }
  }

  if (!hits.length) {
    return `没有匹配：${options.pattern}`
  }
  const body = hits.map(h => `${h.file}:${h.line}: ${h.text}`).join('\n')
  const more = hits.length >= maxHits ? `\n…已截断，最多 ${maxHits} 条` : ''
  return `共 ${hits.length} 条\n${body}${more}`
}

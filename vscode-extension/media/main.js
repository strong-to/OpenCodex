const vscode = acquireVsCodeApi()

const els = {
  messages: document.getElementById('messages'),
  input: document.getElementById('input'),
  btnSend: document.getElementById('btnSend'),
  btnClear: document.getElementById('btnClear'),
  meta: document.getElementById('meta'),
  hitlHost: document.getElementById('hitlHost'),
}

let streamingEl = null
let busy = false

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const FILE_EXT = 'ts|tsx|js|jsx|mjs|cjs|json|css|html|md|py|go|rs|vue|java'
const FILE_TOKEN = new RegExp(
  String.raw`((?:[\w./-]+\/)*[\w.-]+\.(?:${FILE_EXT}))(?::(\d+))?`,
  'i'
)
const FILE_TOKEN_G = new RegExp(FILE_TOKEN.source, 'gi')
const FILE_EXACT = new RegExp(String.raw`^${FILE_TOKEN.source}$`, 'i')

function fileLinkHtml(file, line) {
  const loc = line ? `${file}:${line}` : file
  return `<button type="button" class="file-link" data-path="${escapeHtml(file)}" data-line="${line || ''}">${escapeHtml(loc)}</button>`
}

function linkifyPaths(text) {
  FILE_TOKEN_G.lastIndex = 0
  return text.replace(FILE_TOKEN_G, (m, file, line) => {
    if (!file.includes('/') && !line) return m
    return fileLinkHtml(file, line)
  })
}

function linkifyOutsideTags(html) {
  return html.replace(
    /(<button\b[\s\S]*?<\/button>|<pre\b[\s\S]*?<\/pre>|<code\b[\s\S]*?<\/code>|<[^>]+>)|([^<]+)/g,
    (m, tag, text) => (tag ? tag : linkifyPaths(text))
  )
}

function renderMarkdown(src) {
  const fences = []
  let text = String(src || '').replace(/```[\w-]*\n?([\s\S]*?)```/g, (_, code) => {
    const i = fences.length
    fences.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`)
    return `\u0000FENCE${i}\u0000`
  })

  text = escapeHtml(text)
  text = text.replace(/`([^`]+)`/g, (_, inner) => {
    const exact = inner.trim().match(FILE_EXACT)
    if (exact && (exact[1].includes('/') || exact[2])) {
      return fileLinkHtml(exact[1], exact[2])
    }
    return `<code>${linkifyPaths(inner)}</code>`
  })
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    '<button type="button" class="url-link" data-url="$2">$1</button>'
  )
  text = text.replace(
    /(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?:\/[^\s<&]*)?)/g,
    '<button type="button" class="url-link" data-url="$1">$1</button>'
  )
  text = linkifyOutsideTags(text)

  text = text.replace(/\u0000FENCE(\d+)\u0000/g, (_, i) => `\n\n\u0000PRE${i}\u0000\n\n`)

  const blocks = text.split(/\n{2,}/).map(block => {
    const pre = block.match(/^\u0000PRE(\d+)\u0000$/)
    if (pre) return fences[Number(pre[1])] || ''
    const lines = block.split('\n').filter(Boolean)
    if (!lines.length) return ''
    const heading = lines.length === 1 && lines[0].match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      const n = heading[1].length
      return `<h${n}>${heading[2]}</h${n}>`
    }
    if (lines.every(l => /^[-*]\s+/.test(l))) {
      return `<ul>${lines.map(l => `<li>${l.replace(/^[-*]\s+/, '')}</li>`).join('')}</ul>`
    }
    return `<p>${lines.join('<br>')}</p>`
  })

  return blocks.join('')
}

function bindBodyLinks(root) {
  // clicks are handled by delegation on #messages
  void root
}

function appendMessage(role, text, { markdown = false } = {}) {
  const el = document.createElement('article')
  el.className = `msg ${role}`
  const label = role === 'user' ? '你' : role === 'tool' ? '工具' : 'OpenCodex'
  el.innerHTML = `<div class="role">${label}</div><div class="body"></div>`
  const body = el.querySelector('.body')
  if (markdown && role === 'assistant') {
    body.innerHTML = renderMarkdown(text || '')
    bindBodyLinks(body)
  } else {
    body.textContent = text || ''
  }
  els.messages.appendChild(el)
  els.messages.scrollTop = els.messages.scrollHeight
  return el
}

function toolTitle(name, args) {
  try {
    const parsed = JSON.parse(args || '{}')
    if (name === 'run_command' && parsed.command) return `运行 ${parsed.command}`
    if (name === 'write_file' && parsed.path) return `写入 ${parsed.path}`
    if (name === 'read_file' && parsed.path) return `读取 ${parsed.path}`
    if (name === 'list_files') return `列出 ${parsed.dir || '.'}`
    if (name === 'get_diagnostics') return parsed.path ? `诊断 ${parsed.path}` : '读取诊断'
  } catch {
    /* ignore */
  }
  return name
}

function appendToolStart(name, args) {
  const el = document.createElement('details')
  el.className = 'tool-row run'
  el.open = false
  el.dataset.tool = name
  el.innerHTML = `
    <summary><span class="tool-dot"></span><span class="tool-label">${escapeHtml(toolTitle(name, args))}</span></summary>
    <pre></pre>
  `
  els.messages.appendChild(el)
  els.messages.scrollTop = els.messages.scrollHeight
  return el
}

function completeToolRow(name, result, outcome) {
  const rows = [...els.messages.querySelectorAll('.tool-row.run')]
  const el = rows.reverse().find(r => r.dataset.tool === name) || appendToolStart(name, '{}')
  const failed = Boolean(outcome && outcome.exitCode != null && outcome.exitCode !== 0 && !outcome.running)
  el.classList.remove('run')
  el.classList.add(failed ? 'err' : 'ok')
  const label = el.querySelector('.tool-label')
  if (outcome?.title && label) label.textContent = `${label.textContent} · ${outcome.title}`
  const pre = el.querySelector('pre')
  if (pre) pre.textContent = String(result || '').slice(0, 2500)
}

function appendOutcome(outcome) {
  if (!outcome) return
  const urls = outcome.urls || []
  const errors = outcome.errors || []
  const files = outcome.filesWritten || []
  if (!urls.length && !errors.length && !files.length && !outcome.running) return

  const card = document.createElement('div')
  card.className = 'outcome'
  const bits = []
  if (urls.length) {
    bits.push(`<div class="label">打开地址</div><div class="urls">${urls
      .map(u => `<button type="button" class="url-link" data-url="${escapeHtml(u)}">${escapeHtml(u)}</button>`)
      .join('')}</div>`)
  }
  if (files.length) {
    bits.push(
      `<div class="label">已写入</div>${files
        .map(f => `<button type="button" class="file-link" data-path="${escapeHtml(f)}">${escapeHtml(f)}</button>`)
        .join(' ')}`
    )
  }
  if (errors.length) {
    bits.push(
      `<div class="label">问题位置</div>${errors
        .slice(0, 6)
        .map(e => {
          const loc = e.line ? `${e.file}:${e.line}` : e.file
          return `<div class="err-item"><button type="button" class="file-link" data-path="${escapeHtml(e.file)}" data-line="${e.line || ''}">${escapeHtml(loc)}</button> ${escapeHtml(e.message || '')}</div>`
        })
        .join('')}`
    )
  }
  if (outcome.running && outcome.pid) {
    bits.unshift(`<div class="label">后台进程 PID ${escapeHtml(String(outcome.pid))}</div>`)
  }
  card.innerHTML = bits.join('')
  bindBodyLinks(card)
  els.messages.appendChild(card)
  els.messages.scrollTop = els.messages.scrollHeight
}

function ensureStreaming() {
  if (streamingEl) return streamingEl
  streamingEl = appendMessage('assistant', '', { markdown: true })
  streamingEl.classList.add('streaming')
  streamingEl.dataset.raw = ''
  return streamingEl
}

function finishStreaming() {
  if (!streamingEl) return
  streamingEl.classList.remove('streaming')
  const body = streamingEl.querySelector('.body')
  const raw = streamingEl.dataset.raw || ''
  if (body && raw) {
    body.innerHTML = renderMarkdown(raw)
    body.dataset.md = '1'
  }
  streamingEl = null
}

function setBusy(v) {
  busy = v
  els.btnSend.disabled = v
  els.input.readOnly = v
}

function showThinking(text = '正在思考') {
  let el = document.getElementById('thinking')
  if (!el) {
    el = document.createElement('div')
    el.id = 'thinking'
    el.className = 'thinking'
    el.setAttribute('aria-live', 'polite')
    el.innerHTML =
      '<span class="thinking-text"></span><span class="thinking-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span>'
  }
  el.querySelector('.thinking-text').textContent = text
  els.messages.appendChild(el)
  els.messages.scrollTop = els.messages.scrollHeight
}

function hideThinking() {
  document.getElementById('thinking')?.remove()
}

function showHitl(request) {
  els.hitlHost.hidden = false
  els.hitlHost.innerHTML = ''
  const card = document.createElement('div')
  card.className = 'hitl-card'
  const preview = request.preview
    ? `<pre class="preview">${escapeHtml(request.preview)}</pre>`
    : ''
  card.innerHTML = `
    <div class="hitl-badge">1 项等待确认</div>
    <h3>${escapeHtml(request.title || '需要确认')}</h3>
    <p class="hitl-desc">${escapeHtml(request.description || '')}</p>
    <code class="hitl-detail">${escapeHtml(request.detail || '')}</code>
    ${preview}
    <div class="hitl-actions">
      <button type="button" class="allow" data-ok="1">允许</button>
      <button type="button" class="skip" data-ok="0">跳过</button>
    </div>
  `
  card.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      const approved = btn.getAttribute('data-ok') === '1'
      vscode.postMessage({ type: 'hitl_respond', id: request.id, approved })
      els.hitlHost.hidden = true
      els.hitlHost.innerHTML = ''
      if (busy) showThinking('正在思考')
    })
  })
  els.hitlHost.appendChild(card)
  els.hitlHost.scrollIntoView({ block: 'nearest' })
}

function autoResize() {
  const el = els.input
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 140)}px`
}

function send() {
  const text = els.input.value.trim()
  if (!text || busy) return
  els.input.value = ''
  autoResize()
  vscode.postMessage({ type: 'chat', text })
}

els.btnSend.addEventListener('click', send)
els.btnClear.addEventListener('click', () => vscode.postMessage({ type: 'clear' }))
els.input.addEventListener('input', autoResize)
els.input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
})

els.messages.addEventListener('click', e => {
  const file = e.target.closest('.file-link')
  if (file) {
    vscode.postMessage({
      type: 'open_file',
      path: file.getAttribute('data-path'),
      line: Number(file.getAttribute('data-line') || 0) || undefined,
    })
    return
  }
  const url = e.target.closest('.url-link')
  if (url) {
    vscode.postMessage({ type: 'open_url', url: url.getAttribute('data-url') })
  }
})

window.addEventListener('message', event => {
  const msg = event.data || {}
  if (msg.type === 'user') {
    finishStreaming()
    appendMessage('user', msg.text)
    showThinking('正在思考')
  } else if (msg.type === 'assistant_delta') {
    hideThinking()
    const el = ensureStreaming()
    el.dataset.raw = (el.dataset.raw || '') + (msg.delta || '')
    const body = el.querySelector('.body')
    body.innerHTML = renderMarkdown(el.dataset.raw)
    body.dataset.md = '1'
    els.messages.scrollTop = els.messages.scrollHeight
  } else if (msg.type === 'assistant_done') {
    hideThinking()
    if (streamingEl) {
      streamingEl.dataset.raw = msg.content || streamingEl.dataset.raw || ''
      finishStreaming()
    } else if (msg.content) {
      appendMessage('assistant', msg.content, { markdown: true })
    }
  } else if (msg.type === 'tool') {
    finishStreaming()
    hideThinking()
    if (msg.phase === 'start') {
      appendToolStart(msg.name, msg.detail)
    } else {
      completeToolRow(msg.name, msg.detail, msg.outcome)
      appendOutcome(msg.outcome)
      if (busy) showThinking('正在思考')
    }
  } else if (msg.type === 'hitl') {
    hideThinking()
    showHitl(msg.request || {})
  } else if (msg.type === 'busy') {
    setBusy(Boolean(msg.value))
    if (msg.value) showThinking('正在思考')
    else hideThinking()
  } else if (msg.type === 'agent_status') {
    if (busy && !streamingEl) showThinking('正在思考')
  } else if (msg.type === 'error') {
    hideThinking()
    finishStreaming()
    appendMessage('assistant', `错误：${msg.message}`, { markdown: true })
  } else if (msg.type === 'cleared') {
    els.messages.innerHTML = ''
    streamingEl = null
    els.hitlHost.hidden = true
    els.hitlHost.innerHTML = ''
  } else if (msg.type === 'status') {
    const skills = (msg.skills || []).join(' · ') || '无 Skill'
    els.meta.textContent = msg.error
      ? msg.error
      : `${msg.model || '—'} · ${skills}`
  }
})

vscode.postMessage({ type: 'ready' })
autoResize()

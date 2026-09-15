const vscode = acquireVsCodeApi()

const els = {
  messages: document.getElementById('messages'),
  input: document.getElementById('input'),
  composer: document.querySelector('.composer'),
  btnSend: document.getElementById('btnSend'),
  btnClear: document.getElementById('btnClear'),
  btnAttach: document.getElementById('btnAttach'),
  fileImages: document.getElementById('fileImages'),
  attachList: document.getElementById('attachList'),
  meta: document.getElementById('meta'),
  modePill: document.getElementById('modePill'),
  hitlHost: document.getElementById('hitlHost'),
}

let streamingEl = null
let busy = false
/** @type {Array<{id:string,name:string,mime:string,data:string,dataUrl:string}>} */
let pendingImages = []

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

function appendMessage(role, text, { markdown = false, images = [] } = {}) {
  const el = document.createElement('article')
  el.className = `msg ${role}`
  const label = role === 'user' ? '你' : role === 'tool' ? '工具' : 'Nock'
  el.innerHTML = `<div class="role">${label}</div><div class="body"></div>`
  const body = el.querySelector('.body')
  if (markdown && role === 'assistant') {
    body.innerHTML = renderMarkdown(text || '')
    bindBodyLinks(body)
  } else {
    body.textContent = text || ''
  }
  if (images?.length) {
    const thumbs = document.createElement('div')
    thumbs.className = 'thumbs'
    for (const src of images) {
      const img = document.createElement('img')
      img.src = src
      img.alt = '附图'
      thumbs.appendChild(img)
    }
    el.appendChild(thumbs)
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
    if (name === 'grep' && parsed.pattern) return `搜索 ${parsed.pattern}`
    if (name === 'apply_patch' && parsed.path) return `补丁 ${parsed.path}`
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

/** 达到轮次上限：显示「继续」按钮，保留现场 */
function showPaused(rounds, reason) {
  hideThinking()
  finishStreaming()
  removePaused()

  const card = document.createElement('div')
  card.className = 'paused-card'
  card.id = 'pausedCard'
  card.innerHTML = `
    <div class="paused-head">
      <span class="paused-icon" aria-hidden="true">⏸</span>
      <div>
        <strong>已执行 ${rounds} 轮，任务可能还没完成</strong>
        <p>${escapeHtml(reason || '')}</p>
      </div>
    </div>
    <div class="paused-actions">
      <button type="button" class="paused-continue" id="btnResume">继续</button>
      <button type="button" class="paused-stop" id="btnStop">就到这里</button>
    </div>
  `
  card.querySelector('#btnResume').addEventListener('click', () => {
    removePaused()
    vscode.postMessage({ type: 'resume' })
  })
  card.querySelector('#btnStop').addEventListener('click', () => {
    removePaused()
    appendMessage('assistant', '好的，已停止。需要时再告诉我。', { markdown: true })
  })
  els.messages.appendChild(card)
  els.messages.scrollTop = els.messages.scrollHeight
}

function removePaused() {
  document.getElementById('pausedCard')?.remove()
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

function renderAttachList() {
  if (!els.attachList) return
  if (!pendingImages.length) {
    els.attachList.hidden = true
    els.attachList.innerHTML = ''
    return
  }
  els.attachList.hidden = false
  els.attachList.innerHTML = pendingImages
    .map(
      img =>
        `<div class="attach-chip"><img src="${img.dataUrl}" alt=""><button type="button" class="rm" data-id="${img.id}" aria-label="移除">×</button></div>`
    )
    .join('')
  els.attachList.querySelectorAll('.rm').forEach(btn => {
    btn.addEventListener('click', () => {
      pendingImages = pendingImages.filter(p => p.id !== btn.getAttribute('data-id'))
      renderAttachList()
    })
  })
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif)$/i

function isImageFile(file) {
  if (!file) return false
  if (file.type && file.type.startsWith('image/')) return true
  return IMAGE_EXT.test(file.name || '')
}

function fileToImage(file) {
  return new Promise((resolve, reject) => {
    if (file.type && !file.type.startsWith('image/') && !IMAGE_EXT.test(file.name || '')) {
      reject(new Error('不是图片'))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取失败'))
    reader.onload = () => {
      const src = String(reader.result || '')
      const img = new Image()
      img.onload = () => {
        const max = 1280
        let w = img.width
        let h = img.height
        if (w > max || h > max) {
          const scale = max / Math.max(w, h)
          w = Math.round(w * scale)
          h = Math.round(h * scale)
        }
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        ctx.drawImage(img, 0, 0, w, h)
        const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
        const dataUrl = canvas.toDataURL(mime, 0.82)
        const data = dataUrl.split(',')[1] || ''
        resolve({
          id: `img_${Date.now()}_${Math.random().toString(16).slice(2)}`,
          name: file.name || 'image',
          mime,
          data,
          dataUrl,
        })
      }
      img.onerror = () => reject(new Error('图片无法解析'))
      img.src = src
    }
    reader.readAsDataURL(file)
  })
}

async function addFiles(fileList) {
  const files = [...(fileList || [])].filter(isImageFile)
  for (const file of files) {
    if (pendingImages.length >= 4) break
    if (pendingImages.some(p => p.name === file.name)) continue
    try {
      pendingImages.push(await fileToImage(file))
    } catch {
      /* skip */
    }
  }
  renderAttachList()
}

function collectDroppedFiles(dt) {
  if (!dt) return []
  const fromFiles = [...(dt.files || [])]
  if (fromFiles.length) return fromFiles
  return [...(dt.items || [])]
    .filter(item => item.kind === 'file')
    .map(item => item.getAsFile())
    .filter(Boolean)
}

function collectDroppedUris(dt) {
  if (!dt) return []
  const keys = ['text/uri-list', 'text/plain', 'ResourceURLs', 'application/vnd.code.uri-list']
  const chunks = []
  for (const key of keys) {
    try {
      const raw = dt.getData(key)
      if (raw) chunks.push(raw)
    } catch {
      /* ignore */
    }
  }
  return [
    ...new Set(
      chunks
        .flatMap(raw => String(raw).split(/[\r\n]+/))
        .map(s => s.trim())
        .filter(s => {
          if (!s || s.startsWith('#')) return false
          if (/^(file:|vscode-file:|vscode-resource:)/i.test(s)) return IMAGE_EXT.test(s.split('?')[0])
          if (s.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(s)) return IMAGE_EXT.test(s)
          return false
        })
    ),
  ]
}

function isFileDrag(e) {
  const types = [...(e.dataTransfer?.types || [])]
  return types.some(t => /files|uri-list|resource/i.test(t))
}

function setComposerDrag(on) {
  els.composer?.classList.toggle('drag-over', Boolean(on))
}

function send() {
  const text = els.input.value.trim()
  if ((!text && !pendingImages.length) || busy) return
  const images = pendingImages.map(p => ({ mime: p.mime, data: p.data, name: p.name }))
  els.input.value = ''
  pendingImages = []
  renderAttachList()
  autoResize()
  vscode.postMessage({ type: 'chat', text, images })
}

els.btnSend.addEventListener('click', send)
els.btnClear.addEventListener('click', () => vscode.postMessage({ type: 'clear' }))
els.btnAttach?.addEventListener('click', () => els.fileImages?.click())
els.fileImages?.addEventListener('change', () => {
  addFiles(els.fileImages.files)
  els.fileImages.value = ''
})
els.input.addEventListener('input', autoResize)
els.input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
})
els.input.addEventListener('paste', e => {
  const fromItems = [...(e.clipboardData?.items || [])]
    .map(item => (item.kind === 'file' ? item.getAsFile() : null))
    .filter(Boolean)
  const fromFiles = [...(e.clipboardData?.files || [])]
  const files = fromItems.length ? fromItems : fromFiles
  if (files.length) {
    e.preventDefault()
    addFiles(files)
  }
})
let composerDragDepth = 0

function onComposerDragEnter(e) {
  if (!isFileDrag(e)) return
  e.preventDefault()
  composerDragDepth += 1
  setComposerDrag(true)
}

function onComposerDragOver(e) {
  if (!isFileDrag(e)) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
}

function onComposerDragLeave(e) {
  if (!isFileDrag(e)) return
  composerDragDepth -= 1
  if (composerDragDepth <= 0) {
    composerDragDepth = 0
    setComposerDrag(false)
  }
}

function onComposerDrop(e) {
  if (!isFileDrag(e)) return
  e.preventDefault()
  e.stopPropagation()
  composerDragDepth = 0
  setComposerDrag(false)
  const files = collectDroppedFiles(e.dataTransfer).filter(isImageFile)
  if (files.length) {
    addFiles(files)
    return
  }
  const uris = collectDroppedUris(e.dataTransfer)
  if (uris.length) vscode.postMessage({ type: 'read_images', uris })
}

els.composer?.addEventListener('dragenter', onComposerDragEnter)
els.composer?.addEventListener('dragover', onComposerDragOver, true)
els.composer?.addEventListener('dragleave', onComposerDragLeave)
els.composer?.addEventListener('drop', onComposerDrop, true)

window.addEventListener(
  'dragover',
  e => {
    if (!isFileDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  },
  true
)
window.addEventListener(
  'drop',
  e => {
    if (!isFileDrag(e)) return
    e.preventDefault()
    e.stopPropagation()
    composerDragDepth = 0
    setComposerDrag(false)
    const files = collectDroppedFiles(e.dataTransfer).filter(isImageFile)
    if (files.length) {
      addFiles(files)
      return
    }
    const uris = collectDroppedUris(e.dataTransfer)
    if (uris.length) vscode.postMessage({ type: 'read_images', uris })
  },
  true
)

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
    appendMessage('user', msg.text, { images: msg.images || [] })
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
  } else if (msg.type === 'usage') {
    const last = [...els.messages.querySelectorAll('.msg.assistant')].pop()
    if (last && msg.usage?.label) {
      last.querySelector('.msg-usage')?.remove()
      const el = document.createElement('div')
      el.className = 'msg-usage'
      el.textContent = msg.usage.label
      last.appendChild(el)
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
  } else if (msg.type === 'paused') {
    showPaused(Number(msg.rounds) || 0, msg.reason)
  } else if (msg.type === 'busy') {
    setBusy(Boolean(msg.value))
    if (msg.value) {
      removePaused()
      showThinking('正在思考')
    } else {
      hideThinking()
    }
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
    removePaused()
  } else if (msg.type === 'attach_files') {
    const raw = Array.isArray(msg.files) ? msg.files : []
    const files = raw.map(f => {
      const bin = atob(String(f.data || ''))
      const arr = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
      return new File([arr], f.name || 'image', { type: f.mime || 'image/png' })
    })
    addFiles(files)
  } else if (msg.type === 'status') {
    if (els.modePill) {
      els.modePill.textContent = msg.provider ? `Agent · ${msg.provider}` : 'Agent'
      els.modePill.title = msg.model
        ? `当前 ${msg.provider || ''} · ${msg.model}。点击切换服务。`
        : '点击切换模型服务'
    }
    if (msg.needKey) {
      els.meta.textContent = '点左下角选择模型服务并粘贴该服务的 API Key'
      return
    }
    const bits = [msg.provider, msg.model].filter(Boolean)
    const skills = (msg.skills || []).filter(Boolean)
    if (skills.length) bits.push(skills.join(' · '))
    if (msg.error) {
      els.meta.textContent = bits.length ? `${bits.slice(0, 2).join(' · ')} · ${msg.error}` : msg.error
      return
    }
    els.meta.textContent = bits.join(' · ') || '已就绪'
  }
})

els.modePill?.addEventListener('click', () => {
  vscode.postMessage({ type: 'pick_provider' })
})

vscode.postMessage({ type: 'ready' })
autoResize()

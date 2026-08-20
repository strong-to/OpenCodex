const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

/** 生产子路径 /OpenCodex；本地根路径为空 */
const BASE = window.__BASE__ || ''
const apiPath = p => `${BASE}${p.startsWith('/') ? p : `/${p}`}`

const STORAGE_KEY = 'opencodex.sessions.v1'

const els = {
  shell: $('#shell'),
  sidebar: $('#sidebar'),
  statusDot: $('#statusDot'),
  statusText: $('#statusText'),
  modelChip: $('#modelChip'),
  tavilyChip: $('#tavilyChip'),
  skillCount: null,
  historyCount: $('#historyCount'),
  historyList: $('#historyList'),
  historySearch: $('#historySearch'),
  historySection: $('#historySection'),
  btnHistoryFold: $('#btnHistoryFold'),
  skillList: $('#skillList'),
  messages: $('#messages'),
  welcome: $('#welcome'),
  chatForm: $('#chatForm'),
  chatInput: $('#chatInput'),
  btnSend: $('#btnSend'),
  btnClear: $('#btnClear'),
  btnToggleSidebar: $('#btnToggleSidebar'),
  btnOpenSidebar: $('#btnOpenSidebar'),
  btnOpenSkills: null,
  welcomeSkills: $('#welcomeSkills'),
  busyHint: $('#busyHint'),
  searchDrawer: $('#searchDrawer'),
  demosDrawer: $('#demosDrawer'),
  fileDrawer: $('#fileDrawer'),
  skillDrawer: $('#skillDrawer'),
  searchForm: $('#searchForm'),
  searchQuery: $('#searchQuery'),
  searchResults: $('#searchResults'),
  demoLog: $('#demoLog'),
  demoBasic: $('#demoBasic'),
  demoSearch: $('#demoSearch'),
  demoMulti: $('#demoMulti'),
  fileList: $('#fileList'),
  sandboxSection: $('#sandboxSection'),
  btnSandboxFold: $('#btnSandboxFold'),
  fileTitle: $('#fileTitle'),
  filePreview: $('#filePreview'),
  btnCopyFile: $('#btnCopyFile'),
  skillTitle: $('#skillTitle'),
  skillDetail: $('#skillDetail'),
  hitlModal: $('#hitlModal'),
  hitlHeading: $('#hitlHeading'),
  hitlLead: $('#hitlLead'),
  hitlDesc: $('#hitlDesc'),
  hitlFileMeta: $('#hitlFileMeta'),
  hitlConfirmQ: $('#hitlConfirmQ'),
  hitlOutputDir: $('#hitlOutputDir'),
  hitlAbsolutePath: $('#hitlAbsolutePath'),
  hitlPathBadge: $('#hitlPathBadge'),
  hitlPreview: $('#hitlPreview'),
  hitlApprove: $('#hitlApprove'),
  hitlReject: $('#hitlReject'),
  toastHost: $('#toastHost'),
}

const CODE_REVIEW_TEMPLATE = `请审查以下代码并给出优化建议：

\`\`\`js
// 在此粘贴你的代码

\`\`\``

const SKILL_PROMPTS = {
  'code-review.skill.md': CODE_REVIEW_TEMPLATE,
  'doc-generator.skill.md': '请根据下面的需求生成一份技术文档（Markdown）：\n\n',
  'poem-joke.skill.md': '请把下面古诗改写成现代幽默笑话：床前明月光，疑是地上霜',
  'travel.skill.md': '请帮我规划一份旅游行程：去成都玩三天怎么安排',
  'weather.skill.md': '北京今天天气怎么样，出门要带伞吗？',
}

let busy = false
let pendingHitlId = null
let messageCount = 0
let currentSessionId = null
/** @type {Array<{id:string,title:string,messages:Array<{role:string,content:string}>,updatedAt:number}>} */
let sessions = []

if (window.marked) {
  marked.setOptions({ breaks: true, gfm: true })
}

function toast(message, type = 'ok') {
  const el = document.createElement('div')
  el.className = `toast ${type}`
  el.textContent = message
  els.toastHost.appendChild(el)
  setTimeout(() => el.remove(), 2800)
}

function setBusy(v) {
  busy = v
  els.btnSend.disabled = v
  els.chatInput.disabled = v
  els.busyHint.hidden = !v
}

function openSheet(el) {
  el.hidden = false
}

function closeSheet(el) {
  el.hidden = true
}

function closeAllSheets() {
  $$('.sheet').forEach(closeSheet)
}

$$('.sheet').forEach(sheet => {
  sheet.addEventListener('click', e => {
    if (e.target.matches('[data-close]') || e.target.classList.contains('sheet-backdrop')) {
      closeSheet(sheet)
    }
  })
})

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeAllSheets()
})

$$('[data-panel="search"]').forEach(btn =>
  btn.addEventListener('click', () => {
    els.shell.classList.remove('sidebar-open')
    openSheet(els.searchDrawer)
  })
)
$$('[data-panel="demos"]').forEach(btn =>
  btn.addEventListener('click', () => {
    els.shell.classList.remove('sidebar-open')
    openSheet(els.demosDrawer)
  })
)

function syncSidebarToggle() {
  // desktop: toggle collapsed; mobile: toggle open overlay
  if (window.matchMedia('(max-width: 900px)').matches) {
    els.shell.classList.toggle('sidebar-open')
  } else {
    els.shell.classList.toggle('sidebar-collapsed')
  }
}

els.btnToggleSidebar?.addEventListener('click', () => {
  els.shell.classList.add('sidebar-collapsed')
  els.shell.classList.remove('sidebar-open')
})

els.btnOpenSidebar?.addEventListener('click', syncSidebarToggle)

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderMarkdown(text) {
  if (window.marked) return marked.parse(text || '')
  return escapeHtml(text || '').replace(/\n/g, '<br>')
}

function updateWelcome() {
  els.welcome.hidden = messageCount > 0
}

function autoResizeTextarea() {
  const el = els.chatInput
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}

els.chatInput.addEventListener('input', autoResizeTextarea)

function loadSessions() {
  try {
    sessions = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    if (!Array.isArray(sessions)) sessions = []
  } catch {
    sessions = []
  }
}

function saveSessions() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions))
}

function formatTime(ts) {
  const d = new Date(ts)
  const now = new Date()
  const sameDay = d.toDateString() == now.toDateString()
  if (sameDay) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  }
  return d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

function titleFromMessages(messages) {
  const firstUser = messages.find(m => m.role === 'user')
  const raw = (firstUser?.content || '新对话').replace(/\s+/g, ' ').trim()
  return raw.slice(0, 28) || '新对话'
}

function renderHistoryList(filter = '') {
  const q = filter.trim().toLowerCase()
  const list = sessions
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter(s => !q || s.title.toLowerCase().includes(q))

  els.historyCount.textContent = String(sessions.length)
  els.historyList.innerHTML = ''

  if (!list.length) {
    els.historyList.innerHTML = `<li class="empty-hint">${q ? '无匹配历史' : '暂无历史对话'}</li>`
    return
  }

  for (const s of list) {
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = s.id === currentSessionId ? 'active' : ''
    btn.innerHTML = `<strong>${escapeHtml(s.title)}</strong><span>${formatTime(s.updatedAt)}</span>`
    btn.addEventListener('click', () => openSession(s.id))
    li.appendChild(btn)
    els.historyList.appendChild(li)
  }
}

els.historySearch?.addEventListener('input', () => {
  renderHistoryList(els.historySearch.value)
})

function collectUiMessages() {
  const items = []
  $$('.msg', els.messages).forEach(node => {
    const role = node.classList.contains('user') ? 'user' : 'assistant'
    const bubble = node.querySelector('.bubble')
    const content = bubble?.innerText?.trim() || ''
    if (content) items.push({ role, content })
  })
  return items
}

function persistCurrentSession() {
  const messages = collectUiMessages()
  if (!messages.length) return

  if (!currentSessionId) {
    currentSessionId = `s_${Date.now()}`
    sessions.unshift({
      id: currentSessionId,
      title: titleFromMessages(messages),
      messages,
      updatedAt: Date.now(),
    })
  } else {
    const idx = sessions.findIndex(s => s.id === currentSessionId)
    if (idx >= 0) {
      sessions[idx].messages = messages
      sessions[idx].title = titleFromMessages(messages)
      sessions[idx].updatedAt = Date.now()
    } else {
      sessions.unshift({
        id: currentSessionId,
        title: titleFromMessages(messages),
        messages,
        updatedAt: Date.now(),
      })
    }
  }
  saveSessions()
  renderHistoryList(els.historySearch?.value || '')
}

function renderMessages(messages) {
  els.messages.innerHTML = ''
  messageCount = 0
  for (const m of messages) {
    appendMessage(m.role, m.content, { streaming: false })
  }
  updateWelcome()
}

async function openSession(id) {
  if (busy) return
  persistCurrentSession()
  const session = sessions.find(s => s.id === id)
  if (!session) return

  currentSessionId = session.id
  renderMessages(session.messages)
  try {
    await api('/api/chat/history', {
      method: 'POST',
      body: JSON.stringify({ messages: session.messages }),
    })
  } catch (err) {
    toast(err.message, 'err')
  }
  renderHistoryList(els.historySearch?.value || '')
  els.shell.classList.remove('sidebar-open')
}

async function startNewChat() {
  if (busy) return
  persistCurrentSession()
  currentSessionId = null
  els.messages.innerHTML = ''
  messageCount = 0
  updateWelcome()
  try {
    await api('/api/chat/clear', { method: 'POST', body: '{}' })
  } catch (err) {
    toast(err.message, 'err')
  }
  renderHistoryList(els.historySearch?.value || '')
  els.chatInput.focus()
}

$$('[data-nav="chat"]').forEach(btn => {
  btn.addEventListener('click', startNewChat)
})

function appendMessage(role, content, { streaming = false, filesWritten = [] } = {}) {
  messageCount += 1
  updateWelcome()

  const wrap = document.createElement('article')
  wrap.className = `msg ${role}`
  const name = role === 'user' ? '你' : 'OpenCodex'
  const avatar = role === 'user' ? '你' : 'OC'

  wrap.innerHTML = `
    <div class="msg-head">
      <span class="avatar">${avatar}</span>
      <span class="name">${name}</span>
      <div class="msg-actions">
        <button type="button" class="icon-btn btn-copy" title="复制" aria-label="复制">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/></svg>
        </button>
      </div>
    </div>
    <div class="bubble"></div>
  `

  const bubble = wrap.querySelector('.bubble')
  const copyBtn = wrap.querySelector('.btn-copy')

  if (streaming) {
    bubble.dataset.streaming = '1'
    bubble.textContent = content
  } else {
    bubble.innerHTML = renderMarkdown(content)
  }

  copyBtn.addEventListener('click', async () => {
    const text = bubble.innerText || bubble.textContent || ''
    try {
      await navigator.clipboard.writeText(text)
      toast('已复制到剪贴板')
    } catch {
      toast('复制失败', 'err')
    }
  })

  if (filesWritten?.length) {
    const tag = document.createElement('div')
    tag.className = 'files-tag'
    tag.innerHTML = filesWritten.map(f => `<span>${escapeHtml(f)}</span>`).join('')
    wrap.appendChild(tag)
  }

  els.messages.appendChild(wrap)
  els.messages.scrollTop = els.messages.scrollHeight
  return { wrap, bubble }
}

async function api(path, options = {}) {
  const res = await fetch(apiPath(path), {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || res.statusText)
  return data
}

async function loadStatus() {
  try {
    const data = await api('/api/status')
    els.statusDot.className = 'dot ok'
    els.statusText.textContent = data.name || '已连接'
    els.modelChip.textContent = data.model || '—'
    els.tavilyChip.textContent = data.hasTavily ? 'Tavily 可用' : 'Tavily 未配置'
    els.tavilyChip.classList.toggle('on', Boolean(data.hasTavily))
  } catch (err) {
    els.statusDot.className = 'dot err'
    els.statusText.textContent = '连接失败'
    els.modelChip.textContent = err.message || '—'
  }
}

async function loadSkills() {
  try {
    const { skills } = await api('/api/skills')
    renderWelcomeSkills(skills || [])
    if (els.skillList) {
      els.skillList.innerHTML = ''
      for (const skill of skills || []) {
        const li = document.createElement('li')
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.innerHTML = `<strong>${escapeHtml(skill.name)}</strong><span>${escapeHtml(
          (skill.description || skill.fileName).replace(/\s+/g, ' ').slice(0, 96)
        )}</span>`
        btn.addEventListener('click', () => showSkill(skill.fileName))
        li.appendChild(btn)
        els.skillList.appendChild(li)
      }
    }
  } catch (err) {
    if (els.welcomeSkills) {
      els.welcomeSkills.innerHTML = `<p class="empty-hint">${escapeHtml(err.message)}</p>`
    }
  }
}

function wrapBubbleLines(text, maxChars = 20) {
  const s = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return '暂无说明'
  const lines = []
  for (let i = 0; i < s.length; i += maxChars) {
    lines.push(s.slice(i, i + maxChars))
  }
  return lines.join('\n')
}

function renderWelcomeSkills(skills) {
  if (!els.welcomeSkills) return
  els.welcomeSkills.innerHTML = ''
  if (!skills.length) {
    els.welcomeSkills.innerHTML = '<p class="empty-hint">暂无可用技能</p>'
    return
  }
  for (const skill of skills) {
    const wrap = document.createElement('div')
    wrap.className = 'suggest-chip-wrap'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'suggest-chip'
    btn.textContent = skill.name
    const tip = document.createElement('div')
    tip.className = 'chip-bubble'
    tip.textContent = wrapBubbleLines(skill.description || '', 20)
    tip.setAttribute('role', 'tooltip')
    wrap.appendChild(btn)
    wrap.appendChild(tip)
    btn.addEventListener('click', () => fillSkillPrompt(skill))
    els.welcomeSkills.appendChild(wrap)
  }
}

function fillSkillPrompt(skill) {
  const prompt = SKILL_PROMPTS[skill.fileName] || `请使用「${skill.name}」帮我：`
  els.chatInput.value = prompt
  autoResizeTextarea()
  els.chatInput.focus()
  if (skill.fileName === 'code-review.skill.md') {
    const start = els.chatInput.value.indexOf('// 在此粘贴')
    if (start >= 0) {
      els.chatInput.setSelectionRange(start, start + '// 在此粘贴你的代码'.length)
    }
  } else {
    els.chatInput.setSelectionRange(prompt.length, prompt.length)
  }
  toast(`已填入「${skill.name}」示例，可编辑后发送`)
}

async function showSkill(fileName) {
  const skill = await api(`/api/skills/${encodeURIComponent(fileName)}`)
  els.skillTitle.textContent = skill.name
  els.skillList.hidden = true
  els.skillDetail.hidden = false
  els.skillDetail.innerHTML = `
    <p><code>${escapeHtml(skill.fileName)}</code></p>
    <h3>触发条件</h3>
    <p>${escapeHtml(skill.description || '—')}</p>
    <h3>执行脚本</h3>
    <pre>${escapeHtml(skill.script || '—')}</pre>
    ${skill.examples ? `<h3>示例</h3><pre>${escapeHtml(skill.examples)}</pre>` : ''}
    <p style="margin-top:1rem"><button type="button" class="btn ghost" id="btnBackSkills">返回列表</button></p>
  `
  $('#btnBackSkills', els.skillDetail)?.addEventListener('click', () => {
    els.skillDetail.hidden = true
    els.skillList.hidden = false
    els.skillTitle.textContent = '能力'
  })
  openSheet(els.skillDrawer)
}

function showHitl(id, data) {
  pendingHitlId = id
  const kind = data.kind || 'risk'
  const isFile = kind === 'file_write'

  els.hitlHeading.textContent = isFile ? '确认生成文件' : '需要人工确认'
  els.hitlLead.textContent = isFile
    ? '请确认是否生成该文件，以及存放位置是否正确。'
    : '检测到高风险操作，请确认是否继续。'
  els.hitlDesc.hidden = isFile
  if (!isFile) els.hitlDesc.textContent = data.description || ''
  els.hitlApprove.textContent = isFile ? '确认生成' : '批准继续'
  els.hitlReject.textContent = isFile ? '取消' : '拒绝'

  if (isFile && els.hitlFileMeta) {
    els.hitlFileMeta.hidden = false
    const name = data.filename || '新文件'
    const folder = data.outputDir || ''
    const abs = data.absolutePath || (folder ? `${folder}/${name}` : data.sandboxPath || name)
    if (els.hitlConfirmQ) {
      els.hitlConfirmQ.textContent = `是否确认生成文件「${name}」，并放在以下文件夹内？`
    }
    if (els.hitlOutputDir) els.hitlOutputDir.textContent = folder || '—'
    if (els.hitlAbsolutePath) els.hitlAbsolutePath.textContent = abs
    const safe = data.pathSafe !== false
    els.hitlPathBadge.textContent = safe ? '路径安全' : '越界拦截'
    els.hitlPathBadge.className = `path-badge ${safe ? 'ok' : 'danger'}`
    els.hitlPreview.textContent = data.preview || '（无预览）'
  } else if (els.hitlFileMeta) {
    els.hitlFileMeta.hidden = true
  }

  els.hitlModal.hidden = false
}

async function respondHitl(approved) {
  if (!pendingHitlId) return
  const id = pendingHitlId
  pendingHitlId = null
  els.hitlModal.hidden = true
  if (els.hitlFileMeta) els.hitlFileMeta.hidden = true
  try {
    await api('/api/hitl/respond', {
      method: 'POST',
      body: JSON.stringify({ id, approved }),
    })
    toast(approved ? '已批准' : '已拒绝', approved ? 'ok' : 'err')
  } catch (err) {
    toast(err.message, 'err')
  }
}

function extLabel(name) {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i + 1).slice(0, 4) : 'file'
}

async function loadFiles() {
  if (!els.fileList) return
  try {
    const { files } = await api('/api/files')
    els.fileList.innerHTML = ''
    if (!files?.length) {
      els.fileList.innerHTML = '<li class="empty-hint">暂无产物</li>'
      return
    }
    for (const name of files) {
      const li = document.createElement('li')
      li.className = 'file-item'
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'file-open'
      btn.innerHTML = `<span class="file-ext">${escapeHtml(extLabel(name))}</span><span class="file-name">${escapeHtml(name)}</span>`
      btn.addEventListener('click', () => openFile(name))
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'file-del'
      del.title = '删除'
      del.setAttribute('aria-label', `删除 ${name}`)
      del.textContent = '×'
      del.addEventListener('click', e => {
        e.stopPropagation()
        deleteSandboxFile(name)
      })
      li.appendChild(btn)
      li.appendChild(del)
      els.fileList.appendChild(li)
    }
  } catch (err) {
    els.fileList.innerHTML = `<li class="empty-hint">${escapeHtml(err.message)}</li>`
  }
}

async function deleteSandboxFile(filename) {
  try {
    await api(`/api/files/${encodeURIComponent(filename)}`, { method: 'DELETE' })
    toast(`已删除 ${filename}`)
    await loadFiles()
  } catch (err) {
    toast(err.message, 'err')
  }
}

async function openFile(filename) {
  try {
    const data = await api(`/api/files/${encodeURIComponent(filename)}`)
    els.fileTitle.textContent = `output/${data.filename}`
    els.filePreview.textContent = data.content || ''
    openSheet(els.fileDrawer)
  } catch (err) {
    toast(err.message, 'err')
  }
}

function appendSecurityNote(wrap, files) {
  const note = document.createElement('div')
  note.className = 'security-note'
  note.innerHTML = `
    <span class="sec-step done">HITL 已确认</span>
    <span class="sec-arrow">→</span>
    <span class="sec-step done">路径校验</span>
    <span class="sec-arrow">→</span>
    <span class="sec-step done">写入 output/</span>
    <div class="sec-files">${files.map(f => `<code>output/${escapeHtml(f)}</code>`).join(' ')}</div>
  `
  wrap.appendChild(note)
}

function bindSectionFold(btn, section, { expandTitle, collapseTitle }) {
  btn?.addEventListener('click', () => {
    if (!section) return
    const collapsed = section.classList.toggle('collapsed')
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
    btn.title = collapsed ? expandTitle : collapseTitle
  })
}

bindSectionFold(els.btnHistoryFold, els.historySection, {
  expandTitle: '展开会话列表',
  collapseTitle: '折叠会话列表',
})

bindSectionFold(els.btnSandboxFold, els.sandboxSection, {
  expandTitle: '展开文件列表',
  collapseTitle: '折叠文件列表',
})

els.hitlApprove.addEventListener('click', () => respondHitl(true))
els.hitlReject.addEventListener('click', () => respondHitl(false))

function parseSseBlocks(buffer, onEvent) {
  const parts = buffer.split('\n\n')
  const rest = parts.pop() || ''
  for (const part of parts) {
    const lines = part.split('\n')
    let event = 'message'
    let dataLine = ''
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      if (line.startsWith('data:')) dataLine += line.slice(5).trim()
    }
    if (!dataLine) continue
    try {
      onEvent(event, JSON.parse(dataLine))
    } catch {
      /* ignore */
    }
  }
  return rest
}

async function streamChat(message) {
  appendMessage('user', message)
  const { bubble, wrap } = appendMessage('assistant', '', { streaming: true })
  let full = ''

  setBusy(true)
  try {
    const res = await fetch(apiPath('/api/chat/stream'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.error || res.statusText)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      buffer = parseSseBlocks(buffer, (event, data) => {
        if (event === 'chunk') {
          full += data.delta || ''
          bubble.textContent = full
          els.messages.scrollTop = els.messages.scrollHeight
        } else if (event === 'hitl') {
          showHitl(data.id, data)
        } else if (event === 'hitl_timeout') {
          els.hitlModal.hidden = true
          pendingHitlId = null
          toast('确认超时，已自动拒绝', 'err')
        } else if (event === 'sandbox') {
          loadFiles()
          if (data.files?.length) {
            toast(`沙箱已写入：${data.files.join(', ')}`)
          }
        } else if (event === 'done') {
          bubble.innerHTML = renderMarkdown(data.content || full)
          delete bubble.dataset.streaming
          if (data.filesWritten?.length) {
            const tag = document.createElement('div')
            tag.className = 'files-tag'
            tag.innerHTML = data.filesWritten
              .map(f => `<button type="button" class="file-chip" data-file="${escapeHtml(f)}">${escapeHtml(f)}</button>`)
              .join('')
            wrap.appendChild(tag)
            tag.querySelectorAll('[data-file]').forEach(btn => {
              btn.addEventListener('click', () => openFile(btn.dataset.file))
            })
            appendSecurityNote(wrap, data.filesWritten)
            loadFiles()
          }
          persistCurrentSession()
        } else if (event === 'error') {
          throw new Error(data.error || '流式请求失败')
        }
      })
    }

    if (bubble.dataset.streaming) {
      bubble.innerHTML = renderMarkdown(full || '（无回复）')
      delete bubble.dataset.streaming
      persistCurrentSession()
    }
  } catch (err) {
    bubble.textContent = `请求失败：${err.message}`
    delete bubble.dataset.streaming
    toast(err.message, 'err')
  } finally {
    setBusy(false)
  }
}

els.chatForm.addEventListener('submit', e => {
  e.preventDefault()
  const message = els.chatInput.value.trim()
  if (!message || busy) return
  els.chatInput.value = ''
  autoResizeTextarea()
  streamChat(message)
})

els.chatInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    els.chatForm.requestSubmit()
  }
})

els.btnClear.addEventListener('click', async () => {
  try {
    await api('/api/chat/clear', { method: 'POST', body: '{}' })
    if (currentSessionId) {
      sessions = sessions.filter(s => s.id !== currentSessionId)
      saveSessions()
    }
    currentSessionId = null
    els.messages.innerHTML = ''
    messageCount = 0
    updateWelcome()
    renderHistoryList(els.historySearch?.value || '')
    toast('对话已清空')
  } catch (err) {
    toast(err.message, 'err')
  }
})

els.searchForm.addEventListener('submit', async e => {
  e.preventDefault()
  const query = els.searchQuery.value.trim()
  if (!query) return
  els.searchResults.innerHTML = '<p class="empty-hint">搜索中…</p>'
  try {
    const data = await api('/api/search', {
      method: 'POST',
      body: JSON.stringify({ query }),
    })
    els.searchResults.innerHTML = ''
    if (!data.results?.length) {
      els.searchResults.innerHTML = '<p class="empty-hint">无结果</p>'
      return
    }
    for (const r of data.results) {
      const item = document.createElement('article')
      item.className = 'search-item'
      item.innerHTML = `
        <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener">${escapeHtml(r.title)}</a>
        <p>${escapeHtml(r.content)}</p>
      `
      els.searchResults.appendChild(item)
    }
  } catch (err) {
    els.searchResults.innerHTML = `<p class="empty-hint">${escapeHtml(err.message)}</p>`
    toast(err.message, 'err')
  }
})

function appendDemoLog(line) {
  els.demoLog.textContent += line + '\n'
  els.demoLog.scrollTop = els.demoLog.scrollHeight
}

els.demoBasic.addEventListener('click', async () => {
  els.demoLog.textContent = '运行：基础 Skill…\n'
  els.demoBasic.disabled = true
  try {
    const data = await api('/api/demo/basic', { method: 'POST', body: '{}' })
    for (const item of data.results || []) {
      appendDemoLog(`\n── ${item.poem} ──`)
      appendDemoLog(item.content.slice(0, 500) + (item.content.length > 500 ? '…' : ''))
    }
    appendDemoLog('\n完成')
    toast('基础 Skill 工作流完成')
  } catch (err) {
    appendDemoLog('错误：' + err.message)
    toast(err.message, 'err')
  } finally {
    els.demoBasic.disabled = false
  }
})

els.demoSearch.addEventListener('click', async () => {
  els.demoLog.textContent = '运行：搜索 + 写文件…\n'
  els.demoSearch.disabled = true
  try {
    const data = await api('/api/demo/search', { method: 'POST', body: '{}' })
    appendDemoLog(`查询：${data.query}`)
    appendDemoLog(`搜索条数：${data.searchCount}`)
    appendDemoLog(`写入：${(data.filesWritten || []).join(', ')}`)
    appendDemoLog('\n' + (data.content || '').slice(0, 800))
    toast('搜索工作流完成')
  } catch (err) {
    appendDemoLog('错误：' + err.message)
    toast(err.message, 'err')
  } finally {
    els.demoSearch.disabled = false
  }
})

els.demoMulti.addEventListener('click', async () => {
  els.demoLog.textContent = '运行：多智能体协作…\n'
  els.demoMulti.disabled = true
  try {
    const res = await fetch(apiPath('/api/demo/multi'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.error || res.statusText)
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      buffer = parseSseBlocks(buffer, (event, data) => {
        if (event === 'progress') {
          appendDemoLog(`[${data.stage}] ${data.message}`)
        } else if (event === 'done') {
          appendDemoLog(`\n完成：${data.reportTitle}`)
          appendDemoLog(`文件：${(data.files || []).join(', ')}`)
          if (data.preview) appendDemoLog('\n预览：\n' + data.preview)
          toast('多智能体工作流完成')
        } else if (event === 'error') {
          throw new Error(data.error)
        }
      })
    }
  } catch (err) {
    appendDemoLog('错误：' + err.message)
    toast(err.message, 'err')
  } finally {
    els.demoMulti.disabled = false
  }
})

els.btnCopyFile?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(els.filePreview.textContent || '')
    toast('已复制')
  } catch {
    toast('复制失败', 'err')
  }
})

loadSessions()
renderHistoryList()
await Promise.all([loadStatus(), loadSkills(), loadFiles()])

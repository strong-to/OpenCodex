const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

/** 生产子路径 /Nock（旧路径 /OpenCodex 仍可识别）；本地根路径为空 */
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
  btnAttach: $('#btnAttach'),
  fileImages: $('#fileImages'),
  attachList: $('#attachList'),
  composer: $('#chatForm'),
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
  'travel.skill.md': '请帮我规划一份旅游行程：去成都玩三天怎么安排',
  'weather.skill.md': '北京今天天气怎么样，出门要带伞吗？',
}

/** @type {Array<{id:string,name:string,mime:string,data:string,dataUrl:string}>} */
let pendingImages = []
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
  if (v) els.busyHint.textContent = '生成中…'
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

function renderMarkdownLive(text) {
  let src = String(text || '')
  const fences = (src.match(/```/g) || []).length
  if (fences % 2 === 1) src += '\n```'
  return renderMarkdown(src)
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

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i

function isImageFile(file) {
  if (!file) return false
  if (file.type && file.type.startsWith('image/')) return true
  return IMAGE_EXT.test(file.name || '')
}

function fileToImage(file) {
  return new Promise((resolve, reject) => {
    if (!isImageFile(file)) {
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
        resolve({
          id: `img_${Date.now()}_${Math.random().toString(16).slice(2)}`,
          name: file.name || 'image',
          mime,
          data: dataUrl.split(',')[1] || '',
          dataUrl,
        })
      }
      img.onerror = () => reject(new Error('图片无法解析，请改用 JPG 或 PNG'))
      img.src = src
    }
    reader.readAsDataURL(file)
  })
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

async function addFiles(fileList) {
  const files = [...(fileList || [])].filter(isImageFile)
  if (!files.length) {
    toast('请选择图片', 'err')
    return
  }
  for (const file of files) {
    if (pendingImages.length >= 4) {
      toast('一次最多 4 张图')
      break
    }
    try {
      pendingImages.push(await fileToImage(file))
    } catch (err) {
      toast(err.message || '图片添加失败', 'err')
    }
  }
  renderAttachList()
}

els.btnAttach?.addEventListener('click', () => els.fileImages?.click())
els.fileImages?.addEventListener('change', () => {
  addFiles(els.fileImages.files)
  els.fileImages.value = ''
})

els.composer?.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])].filter(isImageFile)
  if (!files.length) return
  e.preventDefault()
  addFiles(files)
})

els.composer?.addEventListener('dragover', e => {
  if (![...(e.dataTransfer?.types || [])].some(t => /files/i.test(t))) return
  e.preventDefault()
  els.composer.classList.add('drag-over')
})
els.composer?.addEventListener('dragleave', () => els.composer.classList.remove('drag-over'))
els.composer?.addEventListener('drop', e => {
  els.composer.classList.remove('drag-over')
  const files = [...(e.dataTransfer?.files || [])]
  if (!files.length) return
  e.preventDefault()
  addFiles(files)
})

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

function formatMsgTime(ts) {
  const d = new Date(ts || Date.now())
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return time
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
  return `${weekdays[d.getDay()]} ${time}`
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

function messagePlainText(node) {
  const editing = node.querySelector('.msg-edit textarea')
  if (editing) return editing.value.trim()
  const text = (node.dataset.raw || node.querySelector('.bubble')?.innerText || '').trim()
  const hasImgs = Boolean(node.querySelector('.msg-images img'))
  if (hasImgs && !/\[附图/.test(text)) return text ? `${text}\n[附图]` : '[附图]'
  return text
}

function collectUiMessages() {
  const items = []
  $$('.msg', els.messages).forEach(node => {
    const role = node.classList.contains('user') ? 'user' : 'assistant'
    const content = messagePlainText(node)
    if (content) {
      const at = Number(node.dataset.at)
      items.push({ role, content, ...(at ? { at } : {}) })
    }
  })
  return items
}

function persistCurrentSession({ bump = true } = {}) {
  const messages = collectUiMessages()

  if (!messages.length) {
    if (currentSessionId) {
      sessions = sessions.filter(s => s.id !== currentSessionId)
      currentSessionId = null
      saveSessions()
      renderHistoryList(els.historySearch?.value || '')
    }
    return
  }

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
      if (bump) sessions[idx].updatedAt = Date.now()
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
    appendMessage(m.role, m.content, { streaming: false, at: m.at })
  }
  updateWelcome()
}

async function openSession(id) {
  if (busy) return
  persistCurrentSession({ bump: false })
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
  persistCurrentSession({ bump: false })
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

function iconBtn(cls, title, svg) {
  return `<button type="button" class="icon-btn ${cls}" title="${title}" aria-label="${title}">${svg}</button>`
}

const ICONS = {
  copy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/></svg>',
  share: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M15 7l5 5-5 5"/><path d="M4 12h16"/></svg>',
  edit: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4 11.5-11.5z"/></svg>',
  trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/></svg>',
}

async function copyText(text) {
  const value = String(text || '').trim()
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    toast('已复制到剪贴板')
  } catch {
    toast('复制失败', 'err')
  }
}

async function shareText(text) {
  const value = String(text || '').trim()
  if (!value) return
  try {
    if (navigator.share) {
      await navigator.share({ text: value })
      return
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return
  }
  try {
    await navigator.clipboard.writeText(value)
    toast('已复制，可粘贴转发')
  } catch {
    toast('转发失败', 'err')
  }
}

function cancelAllEdits() {
  $$('.msg.user.editing', els.messages).forEach(exitEditMode)
}

function currentEditWrap() {
  return $('.msg.user.editing', els.messages)
}

function exitEditMode(wrap) {
  wrap.classList.remove('editing')
  wrap.querySelector('.msg-edit')?.remove()
  const bubble = wrap.querySelector('.bubble')
  const block = wrap.querySelector('.msg-user-block')
  if (bubble) bubble.hidden = false
  if (block) block.style.width = ''
}

function refreshMessageCount() {
  messageCount = $$('.msg', els.messages).length
  updateWelcome()
}

async function syncServerHistory(messages) {
  try {
    await api('/api/chat/history', {
      method: 'POST',
      body: JSON.stringify({ messages: messages.map(({ role, content }) => ({ role, content })) }),
    })
  } catch (err) {
    toast(err.message, 'err')
  }
}

function removeFollowingMessages(wrap) {
  while (wrap.nextElementSibling) wrap.nextElementSibling.remove()
}

function enterEditMode(wrap) {
  if (busy || wrap.classList.contains('editing')) return
  cancelAllEdits()
  const raw = wrap.dataset.raw || wrap.querySelector('.bubble')?.innerText || ''
  const bubble = wrap.querySelector('.bubble')
  const toolbar = wrap.querySelector('.msg-toolbar')
  const block = wrap.querySelector('.msg-user-block')
  const lockWidth = Math.ceil((bubble || block).getBoundingClientRect().width)
  wrap.classList.add('editing')
  if (block && lockWidth) block.style.width = `${lockWidth}px`
  if (bubble) bubble.hidden = true

  const editor = document.createElement('div')
  editor.className = 'msg-edit'
  editor.innerHTML = `<textarea rows="1"></textarea>`
  const textarea = editor.querySelector('textarea')
  textarea.value = raw
  if (block && toolbar) block.insertBefore(editor, toolbar)
  else (block || wrap).appendChild(editor)
  const fit = () => {
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
  }
  textarea.focus()
  textarea.setSelectionRange(textarea.value.length, textarea.value.length)
  fit()
  textarea.addEventListener('input', fit)
  textarea.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      els.chatForm.requestSubmit()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      exitEditMode(wrap)
    }
  })
}

async function submitEditedMessage(wrap, text) {
  if (!text || busy) return
  wrap.dataset.raw = text
  wrap.dataset.at = String(Date.now())
  const bubble = wrap.querySelector('.bubble')
  if (bubble) bubble.innerHTML = renderMarkdown(text)
  const timeEl = wrap.querySelector('.msg-time')
  if (timeEl) timeEl.textContent = formatMsgTime(Number(wrap.dataset.at))
  exitEditMode(wrap)
  removeFollowingMessages(wrap)
  refreshMessageCount()
  persistCurrentSession()
  const prior = []
  for (const node of $$('.msg', els.messages)) {
    if (node === wrap) break
    prior.push({
      role: node.classList.contains('user') ? 'user' : 'assistant',
      content: messagePlainText(node),
    })
  }
  await syncServerHistory(prior.filter(m => m.content))
  streamChat(text, { skipUser: true })
}

async function deleteUserTurn(wrap) {
  if (busy) return
  if (!window.confirm('删除这条消息？其后的回复也会一起去掉。')) return
  removeFollowingMessages(wrap)
  wrap.remove()
  refreshMessageCount()
  persistCurrentSession()
  await syncServerHistory(collectUiMessages())
}

function appendMessage(role, content, { streaming = false, filesWritten = [], at, images = [] } = {}) {
  messageCount += 1
  updateWelcome()

  const wrap = document.createElement('article')
  wrap.className = `msg ${role}`
  wrap.dataset.raw = content || ''
  wrap.dataset.at = String(at || Date.now())
  const name = role === 'user' ? '你' : 'Nock'
  const avatar = role === 'user' ? '你' : 'N'

  if (role === 'user') {
    wrap.innerHTML = `
      <div class="msg-user-block">
        <div class="bubble"></div>
        <div class="msg-toolbar">
          <span class="msg-time">${escapeHtml(formatMsgTime(Number(wrap.dataset.at)))}</span>
          ${iconBtn('btn-copy', '复制', ICONS.copy)}
          ${iconBtn('btn-share', '转发', ICONS.share)}
          ${iconBtn('btn-edit', '修改', ICONS.edit)}
          ${iconBtn('btn-delete', '删除', ICONS.trash)}
        </div>
      </div>
    `
  } else {
    wrap.innerHTML = `
      <div class="msg-head">
        <span class="avatar">${avatar}</span>
        <span class="name">${name}</span>
      </div>
      <div class="bubble"></div>
      <div class="msg-toolbar">
        ${iconBtn('btn-copy', '复制', ICONS.copy)}
      </div>
    `
  }

  const bubble = wrap.querySelector('.bubble')
  if (streaming) {
    bubble.dataset.streaming = '1'
    bubble.innerHTML = renderMarkdownLive(content)
  } else {
    bubble.innerHTML = renderMarkdown(content)
  }

  if (role === 'user' && images.length) {
    const row = document.createElement('div')
    row.className = 'msg-images'
    for (const src of images) {
      const img = document.createElement('img')
      img.src = src
      img.alt = ''
      row.appendChild(img)
    }
    bubble.prepend(row)
  }

  wrap.querySelectorAll('.btn-copy').forEach(btn => {
    btn.addEventListener('click', () => copyText(messagePlainText(wrap)))
  })
  wrap.querySelector('.btn-share')?.addEventListener('click', () => shareText(messagePlainText(wrap)))
  wrap.querySelector('.btn-edit')?.addEventListener('click', () => enterEditMode(wrap))
  wrap.querySelector('.btn-delete')?.addEventListener('click', () => deleteUserTurn(wrap))
  if (role === 'user') {
    bubble.addEventListener('click', e => {
      if (e.target instanceof Element && e.target.closest('img')) return
      if (busy || wrap.classList.contains('editing')) return
      if (window.getSelection()?.toString()) return
      enterEditMode(wrap)
    })
  }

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
    if (els.tavilyChip) {
      els.tavilyChip.textContent = data.hasTavily ? 'Tavily 可用' : 'Tavily 未配置'
      els.tavilyChip.classList.toggle('on', Boolean(data.hasTavily))
    }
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

function renderWelcomeSkills(skills) {
  if (!els.welcomeSkills) return
  els.welcomeSkills.innerHTML = ''
  if (!skills.length) {
    els.welcomeSkills.innerHTML = '<p class="empty-hint">暂无可用技能</p>'
    return
  }
  for (const skill of skills) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'suggest-chip'
    btn.textContent = skill.name
    btn.addEventListener('click', () => fillSkillPrompt(skill))
    els.welcomeSkills.appendChild(btn)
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

function insertBeforeToolbar(wrap, node) {
  const toolbar = wrap.querySelector('.msg-toolbar')
  if (toolbar) wrap.insertBefore(node, toolbar)
  else wrap.appendChild(node)
}

function appendSecurityNote(wrap, files) {
  const note = document.createElement('div')
  note.className = 'security-note'
  note.innerHTML = `
    <span class="sec-step done">HITL 已确认</span>
    <span class="sec-arrow">→</span>
    <span class="sec-step done">路径校验</span>
    <span class="sec-arrow">→</span>
    <span class="sec-step done">已写入</span>
    <div class="sec-files">${files.map(f => `<code>${escapeHtml(f)}</code>`).join(' ')}</div>
  `
  insertBeforeToolbar(wrap, note)
}

function appendUsage(wrap, usage) {
  if (!usage?.label) return
  wrap.querySelector('.msg-usage')?.remove()
  const el = document.createElement('div')
  el.className = 'msg-usage'
  el.textContent = usage.label
  insertBeforeToolbar(wrap, el)
}

function toolTitle(name, args) {
  try {
    const parsed = JSON.parse(args || '{}')
    if (name === 'run_command' && parsed.command) return `运行 ${parsed.command}`
    if (name === 'apply_patch' && parsed.path) return `补丁 ${parsed.path}`
    if (name === 'write_file' && parsed.path) return `写入 ${parsed.path}`
    if (name === 'read_file' && parsed.path) return `读取 ${parsed.path}`
    if (name === 'grep' && parsed.pattern) return `搜索 ${parsed.pattern}`
    if (name === 'list_files') return `列出 ${parsed.dir || '.'}`
  } catch {
    /* ignore */
  }
  return name
}

function appendToolStart(wrap, name, args) {
  let host = wrap.querySelector('.tool-log')
  if (!host) {
    host = document.createElement('div')
    host.className = 'tool-log'
    insertBeforeToolbar(wrap, host)
  }
  const el = document.createElement('details')
  el.className = 'tool-row run'
  el.dataset.tool = name
  el.innerHTML = `<summary>${escapeHtml(toolTitle(name, args))}</summary><pre></pre>`
  host.appendChild(el)
  return el
}

function completeToolRow(wrap, name, result) {
  const rows = [...wrap.querySelectorAll('.tool-row.run')]
  const el = rows.reverse().find(r => r.dataset.tool === name) || appendToolStart(wrap, name, '{}')
  el.classList.remove('run')
  el.classList.add('ok')
  const pre = el.querySelector('pre')
  if (pre) pre.textContent = String(result || '').slice(0, 2500)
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

async function streamChat(message, { skipUser = false, images = [] } = {}) {
  const thumbs = images.map(img => img.dataUrl || `data:${img.mime};base64,${img.data}`)
  if (!skipUser) appendMessage('user', message, { images: thumbs })
  const { bubble, wrap } = appendMessage('assistant', '', { streaming: true })
  let full = ''

  setBusy(true)
  try {
    const res = await fetch(apiPath('/api/chat/stream'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        images: images.map(img => ({ mime: img.mime, data: img.data, name: img.name })),
      }),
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
          bubble.innerHTML = renderMarkdownLive(full)
          els.messages.scrollTop = els.messages.scrollHeight
        } else if (event === 'hitl') {
          showHitl(data.id, data)
        } else if (event === 'hitl_timeout') {
          els.hitlModal.hidden = true
          pendingHitlId = null
          toast('确认超时，已自动拒绝', 'err')
        } else if (event === 'tool') {
          if (data.phase === 'start') appendToolStart(wrap, data.name, data.args)
          else completeToolRow(wrap, data.name, data.result)
        } else if (event === 'usage') {
          appendUsage(wrap, data)
        } else if (event === 'status' && data.message) {
          els.busyHint.textContent = data.message
        } else if (event === 'sandbox') {
          loadFiles()
          if (data.files?.length) {
            toast(`已写入：${data.files.join(', ')}`)
          }
        } else if (event === 'done') {
          bubble.innerHTML = renderMarkdown(data.content || full)
          delete bubble.dataset.streaming
          if (data.usage) appendUsage(wrap, data.usage)
          if (data.filesWritten?.length) {
            const tag = document.createElement('div')
            tag.className = 'files-tag'
            tag.innerHTML = data.filesWritten
              .map(f => `<button type="button" class="file-chip" data-file="${escapeHtml(f)}">${escapeHtml(f)}</button>`)
              .join('')
            insertBeforeToolbar(wrap, tag)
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
  if (busy) return
  const editing = currentEditWrap()
  if (editing) {
    const text = editing.querySelector('.msg-edit textarea')?.value.trim()
    if (!text) return
    submitEditedMessage(editing, text)
    return
  }
  const message = els.chatInput.value.trim()
  const images = pendingImages.slice()
  if (!message && !images.length) return
  els.chatInput.value = ''
  pendingImages = []
  renderAttachList()
  autoResizeTextarea()
  streamChat(message || (images.length ? '请看图' : ''), { images })
})

document.addEventListener('pointerdown', e => {
  const editing = currentEditWrap()
  if (!editing) return
  const t = e.target
  if (!(t instanceof Node)) return
  if (editing.contains(t)) return
  if (els.btnSend?.contains(t) || (t instanceof Element && t.closest('.send-btn, .attach-btn, #fileImages'))) return
  exitEditMode(editing)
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
await Promise.all([loadStatus(), loadSkills()])

import { APIError, element, json, request, withQuery, type AppContext, type AppInstance } from '../shared'

type Note = { id: string; title: string; body: string; updated: string; version: string }
const notesURL = '/api/notes'
const noteDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export function mount(host: HTMLElement, _context: AppContext): AppInstance {
  const app = element('div', 'os-surface os-notes')
  const sidebar = element('aside', 'os-notes-sidebar')
  const sidebarHeader = element('div', 'os-notes-sidebar-header')
  const sidebarTitle = element('h2', 'os-files-title', 'All notes')
  const refresh = element('button', 'os-action os-icon-action', '↻')
  refresh.type = 'button'
  refresh.title = 'Refresh notes'
  refresh.setAttribute('aria-label', 'Refresh notes')
  sidebarHeader.append(sidebarTitle, refresh)
  const list = element('ul', 'os-notes-list')
  list.setAttribute('aria-label', 'Saved notes')
  const create = element('button', 'os-action os-action-primary os-notes-create', 'New note')
  create.type = 'button'
  sidebar.append(sidebarHeader, list, create)

  const main = element('div', 'os-notes-main')
  const toolbar = element('div', 'os-editor-toolbar os-notes-toolbar')
  const metadata = element('span', 'os-note-date')
  const remove = element('button', 'os-action os-action-danger', 'Delete')
  const save = element('button', 'os-action os-action-primary', 'Save')
  remove.type = save.type = 'button'
  toolbar.append(metadata, remove, save)
  const notice = element('div', 'os-conflict')
  const noticeText = element('span', '', 'This note changed elsewhere. Your draft is still here.')
  noticeText.setAttribute('role', 'status')
  const copy = element('button', 'os-action', 'Save a copy')
  copy.type = 'button'
  notice.append(noticeText, copy)

  const empty = element('div', 'os-app-empty')
  const emptyIcon = element('span', 'os-empty-glyph os-note-empty-glyph')
  emptyIcon.setAttribute('aria-hidden', 'true')
  empty.append(emptyIcon, element('p', '', 'Create a note to get started.'))
  const fields = element('div', 'os-note-fields')
  const title = element('input', 'os-note-title')
  title.type = 'text'
  title.placeholder = 'Untitled note'
  title.maxLength = 125
  title.setAttribute('aria-label', 'Note title')
  const body = element('textarea', 'os-note-body')
  body.placeholder = 'Write a note…'
  body.setAttribute('aria-label', 'Note contents')
  fields.append(title, body)
  const status = element('footer', 'os-status')
  status.setAttribute('role', 'status')
  main.append(toolbar, notice, empty, fields, status)
  app.append(sidebar, main)
  host.append(app)

  let items: Note[] = []
  let current: Note | undefined
  let busy = false
  let conflicted = false
  let loadController: AbortController | undefined
  const dirty = () => !!current && (title.value !== current.title || body.value !== current.body)

  function select(note: Note | undefined) {
    current = note
    title.value = note?.title ?? ''
    body.value = note?.body ?? ''
    conflicted = false
    drawList()
    draw()
  }

  function drawList() {
    list.replaceChildren()
    for (const note of items) {
      const row = element('li')
      const button = element('button', 'os-note-select')
      button.type = 'button'
      button.setAttribute('aria-pressed', String(note.id === current?.id))
      button.append(element('strong', '', note.title), element('span', '', noteDate.format(new Date(note.updated))))
      button.addEventListener('click', () => {
        if (note.id !== current?.id && canClose()) select(note)
      })
      row.append(button)
      list.append(row)
    }
  }

  function draw(message?: string, error = false) {
    empty.hidden = !!current
    fields.hidden = !current
    toolbar.hidden = !current
    metadata.textContent = current?.updated ? noteDate.format(new Date(current.updated)) : 'New note'
    remove.hidden = !current?.id
    create.disabled = refresh.disabled = remove.disabled = copy.disabled = busy
    title.readOnly = body.readOnly = busy
    save.disabled = busy || !dirty() || conflicted
    notice.hidden = !conflicted
    status.textContent = message ?? (current ? dirty() ? 'Unsaved changes' : current.id ? 'Saved' : '' : '')
    status.classList.toggle('os-error', error)
  }

  function canClose() {
    return !busy && (!dirty() || window.confirm('Discard your unsaved note changes?'))
  }

  async function load() {
    const controller = new AbortController()
    loadController = controller
    busy = true
    draw('Loading notes…')
    let message: string | undefined
    try {
      const next = await request<Note[]>(notesURL, { signal: controller.signal })
      if (controller.signal.aborted) return
      items = next
      select(items.find(item => item.id === current?.id) ?? items[0])
    } catch (error) {
      if (!controller.signal.aborted) message = errorText(error)
    } finally {
      if (!controller.signal.aborted) {
        busy = false
        draw(message, !!message)
      }
    }
  }

  async function saveNote(asCopy = false) {
    if (!current || busy || (!asCopy && (!dirty() || conflicted))) return
    busy = true
    draw('Saving note…')
    let message: string | undefined
    try {
      const saved = await request<Note>(notesURL, json('PUT', {
        id: asCopy ? '' : current.id,
        version: asCopy ? '' : current.version,
        title: title.value,
        body: body.value,
      }))
      items = [saved, ...items.filter(item => item.id !== saved.id)]
      select(saved)
    } catch (error) {
      if (error instanceof APIError && error.status === 409) conflicted = true
      message = errorText(error)
    } finally {
      busy = false
      draw(message, !!message)
    }
  }

  refresh.addEventListener('click', () => { if (canClose()) void load() })
  create.addEventListener('click', () => {
    if (!canClose()) return
    select({ id: '', version: '', title: '', body: '', updated: '' })
    title.focus()
  })
  save.addEventListener('click', () => void saveNote())
  copy.addEventListener('click', () => void saveNote(true))
  remove.addEventListener('click', async () => {
    if (!current?.id || busy || !window.confirm(`Delete “${current.title}”?`)) return
    const { id, version } = current
    busy = true
    draw('Deleting note…')
    let message: string | undefined
    try {
      await request(withQuery(notesURL, { id, version }), { method: 'DELETE' })
      items = items.filter(note => note.id !== id)
      select(items[0])
    } catch (error) {
      if (error instanceof APIError && error.status === 409) conflicted = true
      message = errorText(error)
    } finally {
      busy = false
      draw(message, !!message)
    }
  })
  title.addEventListener('input', () => draw())
  body.addEventListener('input', () => draw())
  app.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void saveNote()
    }
  })

  void load()
  return { canClose, dispose() { loadController?.abort() } }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The note operation failed.'
}

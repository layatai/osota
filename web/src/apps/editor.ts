import { APIError, element, json, request, withQuery, type AppContext, type AppInstance } from '../shared'

type TextDocument = { content: string; version: string }
const fileURL = (path: string, location: string) => withQuery('/api/file', { path, location })

export function mount(host: HTMLElement, context: AppContext): AppInstance {
  const app = element('div', 'os-surface os-editor')
  const toolbar = element('header', 'os-editor-toolbar')
  const titleBlock = element('div', 'os-editor-heading')
  const title = element('h2', 'os-file-title', 'Text Editor')
  const pathLabel = element('div', 'os-files-path')
  titleBlock.append(title, pathLabel)
  const open = element('button', 'os-action', 'Open Files')
  const save = element('button', 'os-action os-action-primary', 'Save')
  open.type = save.type = 'button'
  open.addEventListener('click', () => context.openApp('files'))
  toolbar.append(titleBlock, open, save)

  const notice = element('div', 'os-conflict')
  const noticeText = element('span', '', 'This file changed on disk. Your draft is still here.')
  noticeText.setAttribute('role', 'status')
  const reload = element('button', 'os-action', 'Reload file')
  const copy = element('button', 'os-action', 'Save a copy')
  reload.type = copy.type = 'button'
  notice.append(noticeText, reload, copy)

  const empty = element('div', 'os-app-empty')
  const emptyIcon = element('span', 'os-empty-glyph os-editor-empty-glyph')
  emptyIcon.setAttribute('aria-hidden', 'true')
  empty.append(emptyIcon, element('p', '', 'Open a file to edit it.'))
  const textarea = element('textarea', 'os-code-input')
  textarea.spellcheck = false
  textarea.autocapitalize = 'off'
  textarea.setAttribute('aria-label', 'File contents')
  const footer = element('footer', 'os-status os-editor-status')
  const state = element('span')
  state.setAttribute('role', 'status')
  const position = element('span', 'os-code-position')
  footer.append(state, position)

  const dialog = element('dialog', 'os-dialog')
  dialog.setAttribute('aria-labelledby', 'os-copy-heading')
  const form = element('form', 'os-dialog-body')
  const dialogTitle = element('h2', '', 'Save a copy')
  dialogTitle.id = 'os-copy-heading'
  const copyLabel = element('label', 'os-label', 'File path')
  const copyPath = element('input', 'os-input')
  copyPath.required = true
  copyPath.autocomplete = 'off'
  copyLabel.append(copyPath)
  const copyError = element('p', 'os-error')
  copyError.setAttribute('role', 'alert')
  const dialogActions = element('div', 'os-dialog-actions')
  const cancelCopy = element('button', 'os-action', 'Cancel')
  cancelCopy.type = 'button'
  cancelCopy.addEventListener('click', () => dialog.close())
  const confirmCopy = element('button', 'os-action os-action-primary', 'Save copy')
  confirmCopy.type = 'submit'
  dialogActions.append(cancelCopy, confirmCopy)
  form.append(dialogTitle, copyLabel, copyError, dialogActions)
  dialog.append(form)
  app.append(toolbar, notice, empty, textarea, footer, dialog)
  host.append(app)

  let path = ''
  let location = 'Workspace'
  let baseline: TextDocument | undefined
  let operation: AbortController | undefined
  let inspecting = false
  let busy = false
  let conflicted = false
  let disposed = false

  const dirty = () => !!baseline && baseline.content !== textarea.value

  function draw(message?: string, error = false) {
    const editing = !!baseline
    const name = path.split('/').at(-1)
    title.textContent = name || 'Text Editor'
    pathLabel.textContent = path ? `${location}/${path}` : ''
    empty.hidden = editing
    textarea.hidden = !editing
    textarea.readOnly = busy && !dialog.open
    save.disabled = busy || !dirty() || conflicted
    reload.disabled = copy.disabled = busy
    notice.hidden = !conflicted
    state.textContent = message ?? (editing ? dirty() ? 'Unsaved changes' : 'Saved' : '')
    state.classList.toggle('os-error', error)
    updatePosition()
  }

  function updatePosition() {
    if (!baseline) {
      position.textContent = ''
      return
    }
    const before = textarea.value.slice(0, textarea.selectionStart)
    const line = before.split('\n').length
    const column = before.length - before.lastIndexOf('\n')
    position.textContent = `Ln ${line}, Col ${column} · UTF-8`
  }

  function canClose() {
    return !busy && (!dirty() || window.confirm('Discard your unsaved changes?'))
  }

  function setFile(nextPath: string, nextLocation: string, next: TextDocument) {
    path = nextPath
    location = nextLocation
    baseline = next
    textarea.value = next.content
    conflicted = false
  }

  async function load(nextPath: string, nextLocation: string) {
    operation?.abort()
    const controller = new AbortController()
    operation = controller
    busy = true
    draw('Opening file…')
    let message: string | undefined
    try {
      const next = await request<TextDocument>(fileURL(nextPath, nextLocation), { signal: controller.signal })
      if (!controller.signal.aborted) setFile(nextPath, nextLocation, next)
    } catch (error) {
      if (!controller.signal.aborted) message = errorText(error)
    } finally {
      if (operation === controller && !disposed) {
        busy = false
        draw(message, !!message)
        if (!message) textarea.focus()
      }
    }
  }

  async function saveFile() {
    if (!baseline || !dirty() || busy || conflicted) return
    busy = true
    draw('Saving…')
    let message: string | undefined
    try {
      baseline = await request<TextDocument>(fileURL(path, location), json('PUT', { content: textarea.value, version: baseline.version }))
    } catch (error) {
      if (error instanceof APIError && error.status === 409) {
        conflicted = true
        message = 'File changed on disk'
      } else message = errorText(error)
    } finally {
      busy = false
      draw(message, !!message)
    }
  }

  async function checkDisk() {
    if (disposed || busy || inspecting || conflicted || !baseline || document.hidden || !host.getClientRects().length) return
    const expected = baseline
    const checkedPath = path
    const checkedLocation = location
    inspecting = true
    try {
      const next = await request<TextDocument>(fileURL(checkedPath, checkedLocation))
      if (disposed || busy || baseline !== expected || path !== checkedPath || location !== checkedLocation || next.version === expected.version) return
      if (dirty()) {
        conflicted = true
        draw('File changed on disk', true)
      } else {
        const start = textarea.selectionStart
        const end = textarea.selectionEnd
        setFile(checkedPath, checkedLocation, next)
        textarea.setSelectionRange(start, end)
        draw('Updated from disk')
      }
    } catch (error) {
      if (!disposed && !busy && baseline === expected && path === checkedPath && location === checkedLocation && error instanceof APIError && (error.status === 404 || error.status === 415)) {
        conflicted = true
        draw('File is no longer available as text', true)
      }
    } finally {
      inspecting = false
    }
  }

  const refreshTimer = window.setInterval(() => void checkDisk(), 2_000)
  reload.addEventListener('click', () => {
    if (path && canClose()) void load(path, location)
  })
  copy.addEventListener('click', () => {
    const suffix = path.lastIndexOf('.')
    copyPath.value = suffix > path.lastIndexOf('/') + 1 ? `${path.slice(0, suffix)}-copy${path.slice(suffix)}` : `${path}-copy`
    copyError.textContent = ''
    dialog.showModal()
    copyPath.select()
  })
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const destination = copyPath.value.trim()
    if (!destination || busy) return
    busy = true
    confirmCopy.disabled = cancelCopy.disabled = true
    copyError.textContent = ''
    try {
      const saved = await request<TextDocument>(fileURL(destination, location), json('PUT', { content: textarea.value, version: '' }))
      setFile(destination, location, saved)
      dialog.close()
      textarea.focus()
    } catch (error) {
      copyError.textContent = errorText(error)
    } finally {
      busy = false
      confirmCopy.disabled = cancelCopy.disabled = false
      draw()
    }
  })
  save.addEventListener('click', () => void saveFile())
  textarea.addEventListener('input', () => draw())
  textarea.addEventListener('select', updatePosition)
  textarea.addEventListener('keyup', updatePosition)
  textarea.addEventListener('click', updatePosition)
  app.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void saveFile()
    }
  })

  draw()
  return {
    openFile(nextPath, nextLocation = 'Workspace') {
      if ((nextPath !== path || nextLocation !== location) && canClose()) void load(nextPath, nextLocation)
    },
    activate() { void checkDisk() },
    canClose,
    dispose() {
      disposed = true
      operation?.abort()
      window.clearInterval(refreshTimer)
      if (dialog.open) dialog.close()
    },
  }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The file operation failed.'
}

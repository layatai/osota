import { element, json, request, withQuery, type AppContext, type AppInstance } from '../shared'

type Entry = { name: string; path: string; kind: 'file' | 'folder' | 'other'; size: number; modified: string }
const modifiedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const fileURL = (path: string, location: string) => withQuery('/api/file', { path, location })

function button(label: string, action: () => void, variant = '') {
  const node = element('button', `os-action ${variant}`, label)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}

export function mount(host: HTMLElement, context: AppContext): AppInstance {
  const app = element('div', 'os-surface os-files')
  const sidebar = element('nav', 'os-sidebar')
  sidebar.setAttribute('aria-label', 'File locations')
  const terminal = button('Open Terminal', () => context.openApp('terminal'), 'os-location os-location-terminal')
  const locationButtons = new Map<string, HTMLButtonElement>()
  const locationPicker = element('select', 'os-location-picker')
  locationPicker.setAttribute('aria-label', 'File location')
  locationPicker.hidden = true
  locationPicker.addEventListener('change', () => {
    const next = locationPicker.value
    locationPicker.value = location
    void navigate('.', false, next)
  })
  sidebar.append(terminal)

  function addLocation(label: string) {
    const shortcut = button(label, () => void navigate('.', false, label), 'os-location')
    const icon = element('span', 'os-file-glyph os-glyph-folder')
    icon.setAttribute('aria-hidden', 'true')
    shortcut.prepend(icon)
    locationButtons.set(label, shortcut)
    sidebar.insertBefore(shortcut, terminal)
    locationPicker.append(new Option(label, label))
    locationPicker.hidden = locationButtons.size < 2
  }
  addLocation('Workspace')

  const main = element('section', 'os-box-main')
  const heading = element('h2', 'os-files-title', 'Workspace')
  const pathLabel = element('span', 'os-files-path', '/')
  const pathBar = element('div', 'os-path-bar')
  const goUp = button('↑', () => void navigate(parent(directory)), 'os-icon-action')
  goUp.title = 'Parent folder'
  goUp.setAttribute('aria-label', 'Parent folder')
  const refresh = button('↻', () => void navigate(directory), 'os-icon-action')
  refresh.title = 'Refresh files'
  refresh.setAttribute('aria-label', 'Refresh files')
  const pathName = element('div', 'os-path-name')
  pathName.append(heading, pathLabel)
  pathBar.append(goUp, pathName, locationPicker, refresh)

  const toolbar = element('div', 'os-toolbar')
  toolbar.setAttribute('aria-label', 'File actions')
  const upload = element('input')
  upload.type = 'file'
  upload.hidden = true
  const newFile = button('New file', () => showDialog('file'), 'os-action-primary')
  const newFolder = button('New folder', () => showDialog('folder'))
  const uploadButton = button('Upload', () => upload.click())
  const openButton = button('Open', () => { if (selected) open(selected) })
  const download = element('a', 'os-action', 'Download')
  download.download = ''
  const remove = button('Delete', () => showDialog('delete'), 'os-action-danger')
  toolbar.append(newFile, newFolder, uploadButton, openButton, download, remove, upload)

  const tableScroll = element('div', 'os-table-scroll')
  const table = element('table', 'os-file-table')
  table.setAttribute('aria-label', 'Workspace files')
  const head = table.createTHead().insertRow()
  for (const label of ['Name', 'Modified', 'Size']) {
    const cell = element('th', '', label)
    cell.scope = 'col'
    head.append(cell)
  }
  const body = table.createTBody()
  tableScroll.append(table)
  const status = element('footer', 'os-status')
  status.setAttribute('role', 'status')
  main.append(pathBar, toolbar, tableScroll, status)

  const dialog = element('dialog', 'os-dialog')
  const form = element('form', 'os-dialog-body')
  const dialogTitle = element('h2')
  dialogTitle.id = 'workspace-dialog-title'
  dialog.setAttribute('aria-labelledby', dialogTitle.id)
  const dialogMessage = element('p')
  const nameLabel = element('label', 'os-label', 'Name')
  const name = element('input', 'os-input')
  name.required = true
  name.autocomplete = 'off'
  name.maxLength = 255
  nameLabel.append(name)
  const dialogError = element('p', 'os-error')
  dialogError.setAttribute('role', 'alert')
  const dialogActions = element('div', 'os-dialog-actions')
  const cancelDialog = button('Cancel', () => dialog.close())
  const confirmDialog = element('button', 'os-action os-action-primary')
  confirmDialog.type = 'submit'
  dialogActions.append(cancelDialog, confirmDialog)
  form.append(dialogTitle, dialogMessage, nameLabel, dialogError, dialogActions)
  dialog.append(form)
  app.append(sidebar, main, dialog)
  host.append(app)

  let directory = '.'
  let location = 'Workspace'
  let entries: Entry[] = []
  let selected: Entry | undefined
  let listing: AbortController | undefined
  let loaded = false
  let busy = false
  let mode: 'file' | 'folder' | 'delete' = 'file'
  let disposed = false

  function selection() {
    openButton.hidden = !selected || selected.kind === 'other'
    download.hidden = selected?.kind !== 'file'
    if (selected?.kind === 'file') download.href = withQuery('/api/download', { path: selected.path, location })
    else download.removeAttribute('href')
    remove.hidden = !selected
    for (const row of body.rows) {
      const active = row.dataset.path === selected?.path
      row.classList.toggle('os-selected', active)
      row.querySelector('button')?.setAttribute('aria-pressed', String(active))
    }
    const count = `${entries.length} ${entries.length === 1 ? 'item' : 'items'}`
    status.textContent = selected ? `${count} · ${selected.name} selected` : count
    status.classList.remove('os-error')
  }

  function render() {
    heading.textContent = directory === '.' ? location : directory.split('/').at(-1) ?? location
    pathLabel.textContent = directory === '.' ? '/' : `/${directory}`
    table.setAttribute('aria-label', `${location} files`)
    locationPicker.value = location
    goUp.disabled = directory === '.'
    for (const [label, shortcut] of locationButtons) shortcut.setAttribute('aria-current', label === location ? 'page' : 'false')
    body.replaceChildren()
    for (const entry of entries) {
      const row = body.insertRow()
      row.dataset.path = entry.path
      const label = button(entry.name, () => { selected = entry; selection() }, 'os-file-name')
      const symbol = element('span', `os-file-glyph os-glyph-${entry.kind}`)
      symbol.setAttribute('aria-hidden', 'true')
      label.prepend(symbol)
      label.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        open(entry)
      })
      row.addEventListener('click', () => { selected = entry; selection() })
      row.addEventListener('dblclick', () => open(entry))
      row.insertCell().append(label)
      row.insertCell().textContent = modifiedDate.format(new Date(entry.modified))
      row.insertCell().textContent = entry.kind === 'file' ? fileSize(entry.size) : '—'
    }
    if (!entries.length) {
      const empty = body.insertRow().insertCell()
      empty.colSpan = 3
      empty.className = 'os-file-empty'
      empty.textContent = 'This folder is empty.'
    }
    selection()
  }

  async function navigate(target: string, quiet = false, targetLocation = location) {
    if (quiet && listing) return
    listing?.abort()
    const controller = new AbortController()
    listing = controller
    if (!quiet) {
      status.textContent = 'Loading files…'
      status.classList.remove('os-error')
    }
    try {
      const next = await request<Entry[]>(withQuery('/api/files', { path: target, location: targetLocation }), { signal: controller.signal })
      if (controller.signal.aborted || disposed) return
      if (quiet && loaded && targetLocation === location && next.length === entries.length && next.every((entry, index) => {
        const old = entries[index]!
        return entry.path === old.path && entry.kind === old.kind && entry.modified === old.modified && entry.size === old.size
      })) return
      const previous = target === directory && targetLocation === location ? selected?.path : undefined
      location = targetLocation
      directory = target
      entries = next
      loaded = true
      selected = entries.find(entry => entry.path === previous)
      render()
    } catch (error) {
      if (!controller.signal.aborted && !quiet) showStatus(error)
    } finally {
      if (listing === controller) listing = undefined
    }
  }

  function open(entry: Entry) {
    if (entry.kind === 'folder') void navigate(entry.path)
    if (entry.kind === 'file') context.openFile(entry.path, location)
  }

  function showStatus(error: unknown) {
    status.textContent = error instanceof Error ? error.message : 'The file operation failed.'
    status.classList.add('os-error')
  }

  function showDialog(action: typeof mode) {
    if (busy || dialog.open || (action === 'delete' && !selected)) return
    mode = action
    const deleting = mode === 'delete'
    dialogTitle.textContent = deleting ? 'Delete item?' : mode === 'file' ? 'New file' : 'New folder'
    dialogMessage.textContent = deleting ? `${selected!.name} will be removed from ${location === 'Workspace' ? 'the workspace' : location}.` : ''
    dialogMessage.hidden = !deleting
    nameLabel.hidden = deleting
    name.disabled = deleting
    name.value = ''
    dialogError.textContent = ''
    confirmDialog.textContent = deleting ? 'Delete' : 'Create'
    confirmDialog.classList.toggle('os-action-danger', deleting)
    dialog.showModal()
    if (deleting) cancelDialog.focus()
    else name.focus()
  }

  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const value = name.value.trim()
    if (busy) return
    if (mode !== 'delete' && !validName(value)) {
      dialogError.textContent = 'Enter a name without slashes.'
      return
    }
    busy = true
    cancelDialog.disabled = confirmDialog.disabled = true
    const current = directory
    const currentLocation = location
    const target = mode === 'delete' ? selected!.path : join(current, value)
    try {
      switch (mode) {
        case 'file': await request(fileURL(target, currentLocation), json('PUT', { content: '', version: '' })); break
        case 'folder': await request(withQuery('/api/folder', { path: target, location: currentLocation }), { method: 'POST' }); break
        case 'delete': await request(fileURL(target, currentLocation), { method: 'DELETE' }); break
      }
      if (disposed) return
      dialog.close()
      if (location === currentLocation && directory === current) await navigate(current)
      if (mode === 'file' && !disposed && location === currentLocation) context.openFile(target, currentLocation)
    } catch (error) {
      dialogError.textContent = error instanceof Error ? error.message : 'The file operation failed.'
    } finally {
      busy = false
      cancelDialog.disabled = confirmDialog.disabled = false
    }
  })

  upload.addEventListener('change', async () => {
    const file = upload.files?.[0]
    const current = directory
    const currentLocation = location
    upload.value = ''
    if (!file || busy) return
    busy = true
    uploadButton.disabled = true
    status.textContent = `Uploading ${file.name}…`
    try {
      await request(withQuery('/api/upload', { path: join(current, file.name), location: currentLocation }), { method: 'PUT', body: file })
      if (!disposed && location === currentLocation && directory === current) await navigate(current)
    } catch (error) {
      if (!disposed) showStatus(error)
    } finally {
      busy = false
      uploadButton.disabled = false
    }
  })

  selection()
  void navigate('.')
  void request<string[]>('/api/locations').then((locations) => {
    if (disposed) return
    for (const label of locations) {
      if (!locationButtons.has(label)) addLocation(label)
    }
  }).catch((error) => {
    if (!disposed) showStatus(error)
  })
  function refreshVisible() {
    if (!disposed && !busy && !dialog.open && !document.hidden && host.getClientRects().length) void navigate(directory, true)
  }
  const refreshTimer = window.setInterval(refreshVisible, 4_000)
  return {
    activate: refreshVisible,
    dispose() {
      disposed = true
      listing?.abort()
      window.clearInterval(refreshTimer)
      if (dialog.open) dialog.close()
    },
  }
}

function validName(name: string) {
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/\u0000]/u.test(name)
}

function join(directory: string, name: string) { return directory === '.' ? name : `${directory}/${name}` }

function parent(directory: string) { return directory.split('/').slice(0, -1).join('/') || '.' }

function fileSize(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

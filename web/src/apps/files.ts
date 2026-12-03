import { onResume } from '../connection'
import type { MenuItem } from '../context-menu'
import { json, request, withQuery, type AppContext, type AppInstance } from '../shared'
import { mountAppTabs } from '../ui/app-tabs'
import {
  Button, Color, CommandMenu, Divider, HStack, Image, Label, Link, List, Menu, mount as mountView, NavigationSplitView,
  Picker, Spacer, state, Table, TableColumn, Text, TextField, View, VStack,
} from '../ui'

type Entry = { name: string; path: string; kind: 'file' | 'folder' | 'other'; size: number; modified: string }
type Operation = 'copy' | 'move'
type TransferItem = { entry: Entry; location: string; operation: Operation }
type Destination = { folder: string; location: string }
type DialogMode = 'file' | 'folder' | 'delete' | 'rename'
// Shared by every Files window, like the Finder pasteboard.
const clipboard = state<TransferItem | undefined>(undefined)
const dragType = 'application/x-osota-file'
const modifiedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const fileURL = (path: string, location: string) => withQuery('/api/file', { path, location })
const errorColor = '#8a3f34'

export function mount(host: HTMLElement, context: AppContext): AppInstance {
  return mountAppTabs(host, 'Files', (panel, tab) => mountFolder(panel, context, tab.setTitle), { title: () => 'Workspace' })
}

function mountFolder(host: HTMLElement, context: AppContext, setTitle: (title: string) => void): AppInstance {
  const directory = state('.')
  const location = state('Workspace')
  const locations = state(['Workspace'])
  const entries = state<Entry[]>([])
  const selectedPath = state<string | undefined>(undefined)
  const busy = state(false)
  const message = state<{ text: string; error: boolean } | undefined>(undefined)
  const dialog = state<DialogMode | undefined>(undefined)
  const name = state('')
  const dialogError = state('')
  const dragging = state(false)
  const lifetime = new AbortController()
  let listing: AbortController | undefined
  let listingError: typeof message.value
  let locationsState: 'loading' | 'loaded' | undefined
  let loaded = false
  let disposed = false
  let drag: TransferItem | undefined
  let nameField: HTMLInputElement | undefined

  const selected = () => entries.value.find(entry => entry.path === selectedPath.value)
  const select = (entry: Entry | undefined) => { selectedPath.value = entry?.path; message.value = undefined }
  const say = (text: string, error = false) => { message.value = { text, error } }
  const showError = (error: unknown) => say(error instanceof Error ? error.message : 'The file operation failed.', true)
  const statusText = () => {
    if (message.value) return message.value.text
    const count = `${entries.value.length} ${entries.value.length === 1 ? 'item' : 'items'}`
    const entry = selected()
    return entry ? `${count} · ${entry.name} selected` : count
  }

  async function navigate(target: string, quiet = false, targetLocation = location.value) {
    if (quiet && listing) return
    listing?.abort()
    const controller = new AbortController()
    listing = controller
    if (!quiet) say('Loading files…')
    try {
      const next = await request<Entry[]>(withQuery('/api/files', { path: target, location: targetLocation }), { signal: controller.signal })
      if (controller.signal.aborted || disposed) return
      if (listingError && message.value === listingError) message.value = undefined
      listingError = undefined
      const old = entries.value
      if (quiet && loaded && targetLocation === location.value && next.length === old.length && next.every((entry, index) => {
        const before = old[index]!
        return entry.path === before.path && entry.kind === before.kind && entry.modified === before.modified && entry.size === before.size
      })) return
      const previous = target === directory.value && targetLocation === location.value ? selectedPath.value : undefined
      location.value = targetLocation
      directory.value = target
      setTitle(target === '.' ? targetLocation : target.split('/').at(-1) ?? target)
      entries.value = next
      loaded = true
      selectedPath.value = next.some(entry => entry.path === previous) ? previous : undefined
      if (!quiet) message.value = undefined
    } catch (error) {
      if (!controller.signal.aborted && (!quiet || !loaded)) {
        showError(error)
        listingError = message.value
      }
    } finally {
      if (listing === controller) listing = undefined
    }
  }

  function open(entry: Entry) {
    if (entry.kind === 'folder') void navigate(entry.path)
    if (entry.kind === 'file') context.openFile(entry.path, location.value)
  }

  function showDialog(mode: DialogMode) {
    const entry = selected()
    if (busy.value || dialog.value || ((mode === 'delete' || mode === 'rename') && !entry)) return
    name.value = mode === 'rename' ? entry!.name : ''
    dialogError.value = ''
    dialog.value = mode
    if (mode === 'rename') requestAnimationFrame(() => nameField?.select())
  }

  async function submitDialog() {
    const mode = dialog.value
    const entry = selected()
    const value = name.value.trim()
    if (!mode || busy.value) return
    if (mode !== 'delete' && !validName(value)) {
      dialogError.value = 'Enter a name without slashes.'
      return
    }
    busy.value = true
    const current = directory.value
    const currentLocation = location.value
    const target = mode === 'delete' ? entry!.path : join(current, value)
    try {
      switch (mode) {
        case 'rename': {
          const original = entry!.path
          if (original !== target) {
            await transfer('move', original, currentLocation, target, currentLocation)
            const held = clipboard.value
            if (held?.location === currentLocation && held.entry.path === original) {
              clipboard.value = { ...held, entry: { ...held.entry, name: value, path: target } }
            }
            selectedPath.value = target
          }
          break
        }
        case 'file': await request(fileURL(target, currentLocation), json('PUT', { content: '', version: '' })); break
        case 'folder': await request(withQuery('/api/folder', { path: target, location: currentLocation }), { method: 'POST' }); break
        case 'delete': await request(fileURL(target, currentLocation), { method: 'DELETE' }); break
      }
      if (disposed) return
      busy.value = false
      dialog.value = undefined
      if (location.value === currentLocation && directory.value === current) await navigate(current)
      if (mode === 'file' && !disposed && location.value === currentLocation) context.openFile(target, currentLocation)
    } catch (error) {
      dialogError.value = error instanceof Error ? error.message : 'The file operation failed.'
    } finally {
      busy.value = false
    }
  }

  function transfer(operation: Operation, from: string, source: string, to: string, destination: string) {
    return request<void>(withQuery('/api/transfer', { location: source }), json('POST', { operation, from, to, destination }))
  }

  function remember(entry: Entry, operation: Operation) {
    clipboard.value = { entry, operation, location: location.value }
    say(`Ready to ${operation} ${entry.name}. Choose Paste in the destination folder.`)
  }

  async function pasteInto(folder: string) {
    if (clipboard.value) await place(clipboard.value, { folder, location: location.value })
  }

  async function place(item: TransferItem, { folder, location: destination }: Destination) {
    if (busy.value || dialog.value || disposed) return
    const sameFolder = item.location === destination && parent(item.entry.path) === folder
    if (sameFolder && item.operation === 'move') {
      showError(new Error('This item is already in that folder.'))
      return
    }
    const label = sameFolder ? duplicateName(item.entry, entries.value) : item.entry.name
    const target = join(folder, label)
    busy.value = true
    say(item.operation === 'copy' ? 'Copying…' : 'Moving…')
    try {
      await transfer(item.operation, item.entry.path, item.location, target, destination)
      const held = clipboard.value
      if (item.operation === 'move' && held?.location === item.location && held.entry.path === item.entry.path) {
        clipboard.value = held.operation === 'move' ? undefined : { ...held, location: destination, entry: { ...held.entry, path: target, name: label } }
      }
      if (!disposed && (location.value === destination || location.value === item.location)) {
        await navigate(directory.value)
        say(location.value === destination ? `${label} ${item.operation === 'copy' ? 'copied' : 'moved'}.` : `Moved ${label} to ${destination}.`)
      }
    } catch (error) {
      if (!disposed) showError(error)
    } finally {
      busy.value = false
    }
  }

  // Drag and drop moves.
  function draggedTo(to: Destination) {
    const item = drag
    if (!item || busy.value || dialog.value) return
    if (item.location === to.location && (parent(item.entry.path) === to.folder ||
      (item.entry.kind === 'folder' && (to.folder === item.entry.path || to.folder.startsWith(item.entry.path + '/'))))) return
    return item
  }
  const dropOn = (view: View, destination: () => Destination) => view.dropDestination(
    dragType,
    () => !!draggedTo(destination()),
    () => {
      const to = destination()
      const item = draggedTo(to)
      finishDrag()
      if (item) void place(item, to)
    },
  )
  function finishDrag() {
    drag = undefined
    dragging.value = false
  }

  const upload = document.createElement('input')
  upload.type = 'file'
  upload.hidden = true
  upload.addEventListener('change', async () => {
    const file = upload.files?.[0]
    const current = directory.value
    const currentLocation = location.value
    upload.value = ''
    if (!file || busy.value) return
    busy.value = true
    say(`Uploading ${file.name}…`)
    try {
      await request(withQuery('/api/upload', { path: join(current, file.name), location: currentLocation }), { method: 'PUT', body: file })
      if (!disposed && location.value === currentLocation && directory.value === current) await navigate(current)
    } catch (error) {
      if (!disposed) showError(error)
    } finally {
      busy.value = false
    }
  })

  const downloadURL = () => {
    const entry = selected()
    return entry?.kind === 'file' ? withQuery('/api/download', { path: entry.path, location: location.value }) : undefined
  }
  function download(entry: Entry) {
    if (entry.kind !== 'file') return
    const link = document.createElement('a')
    link.href = withQuery('/api/download', { path: entry.path, location: location.value })
    link.download = ''
    link.click()
  }
  function editEntry(entry: Entry, mode: 'rename' | 'delete') {
    select(entry)
    showDialog(mode)
  }

  function itemActions(entry: Entry): MenuItem[] {
    return [
      { label: 'Open', disabled: entry.kind === 'other', action: () => open(entry) },
      { label: 'Download', disabled: entry.kind !== 'file', action: () => download(entry) },
      null,
      { label: 'Rename…', disabled: busy.value, action: () => editEntry(entry, 'rename') },
      { label: 'Copy', disabled: busy.value, action: () => remember(entry, 'copy') },
      { label: 'Cut', disabled: busy.value, action: () => remember(entry, 'move') },
      ...(entry.kind === 'folder' && clipboard.value ? [
        { label: 'Paste Into', disabled: busy.value, action: () => void pasteInto(entry.path) },
      ] : []),
      null,
      { label: 'Delete…', disabled: busy.value, danger: true, action: () => editEntry(entry, 'delete') },
    ]
  }
  function folderActions(): MenuItem[] {
    return [
      { label: 'New File…', disabled: busy.value, action: () => showDialog('file') },
      { label: 'New Folder…', disabled: busy.value, action: () => showDialog('folder') },
      { label: 'Upload…', disabled: busy.value, action: () => upload.click() },
      null,
      { label: 'Paste', disabled: busy.value || !clipboard.value, action: () => void pasteInto(directory.value) },
      { label: 'Refresh', action: () => void navigate(directory.value) },
    ]
  }

  // File commands step aside while the user works with text, so the browser handles the keys.
  const editingText = () => !!document.activeElement?.matches('input, textarea, select') || !!window.getSelection()?.toString()

  const sidebar = VStack({ alignment: 'leading', spacing: 4 },
    List(() => locations.value, label => dropOn(
      Button(Label(label, { systemImage: 'folder' }), () => void navigate('.', false, label))
        .buttonStyle('plain')
        .accessibilityAddTraits('isSelected', () => label === location.value)
        .className('os-location'),
      () => ({ folder: '.', location: label }),
    )).accessibilityLabel('File locations').frame({ maxWidth: Infinity }),
    Button(Label('Open Terminal', { systemImage: 'terminal' }), () => context.openApp('terminal'))
      .buttonStyle('plain').className('os-location'),
  ).padding(8).attribute('data-file-drag', () => dragging.value ? '' : null)

  const nameSheet = () => VStack({ alignment: 'leading', spacing: 12 },
    Text(() => ({ delete: 'Delete item?', rename: 'Rename item', file: 'New file', folder: 'New folder' })[dialog.value ?? 'file'])
      .font('title2').accessibilityAddTraits('isHeader'),
    Text(() => `${selected()?.name ?? ''} will be removed from ${location.value === 'Workspace' ? 'the workspace' : location.value}.`)
      .hidden(() => dialog.value !== 'delete'),
    VStack({ alignment: 'leading', spacing: 4 },
      Text('Name').fontWeight(600),
      TextField('Name', name.binding)
        .onSubmit(() => void submitDialog())
        .modifier(e => { nameField = e as HTMLInputElement; nameField.maxLength = 255; return e })
        .frame({ maxWidth: Infinity }),
    ).frame({ maxWidth: Infinity }).hidden(() => dialog.value === 'delete'),
    Text(() => dialogError.value).foregroundStyle(errorColor).hidden(() => !dialogError.value),
    HStack({ spacing: 8 },
      Spacer(),
      Button('Cancel', () => { dialog.value = undefined }, { role: 'cancel' }).disabled(() => busy.value),
      Button(() => ({ delete: 'Delete', rename: 'Rename', file: 'Create', folder: 'Create' })[dialog.value ?? 'file'], () => void submitDialog())
        .buttonStyle('borderedProminent')
        .attribute('data-role', () => dialog.value === 'delete' ? 'destructive' : null)
        .disabled(() => busy.value),
    ).frame({ maxWidth: Infinity }),
  ).padding(16)

  const detail = VStack({ spacing: 0 },
    HStack({ spacing: 4 },
      dropOn(
        Button(Image({ systemName: 'arrow.up' }), () => void navigate(parent(directory.value)))
          .accessibilityLabel('Parent folder').help('Parent folder').disabled(() => directory.value === '.'),
        () => ({ folder: parent(directory.value), location: location.value }),
      ),
      VStack({ alignment: 'leading', spacing: 0 },
        Text(() => directory.value === '.' ? location.value : directory.value.split('/').at(-1) ?? location.value).font('title2').lineLimit(1),
        Text(() => directory.value === '.' ? '/' : `/${directory.value}`).font('caption').foregroundStyle(Color.secondary).lineLimit(1),
      ).frame({ maxWidth: Infinity, alignment: 'leading' }),
      Picker('File location', { get: () => location.value, set: next => void navigate('.', false, next) }, () => locations.value)
        .className('os-location-picker').hidden(() => locations.value.length < 2),
      Button(Image({ systemName: 'arrow.clockwise' }), () => void navigate(directory.value)).accessibilityLabel('Refresh files').help('Refresh files'),
    ).frame({ maxWidth: Infinity, minHeight: 40 }).padding(12, 'horizontal'),
    HStack({ spacing: 4 },
      Button('New file', () => showDialog('file')).buttonStyle('borderedProminent').disabled(() => busy.value),
      Button('New folder', () => showDialog('folder')).disabled(() => busy.value),
      Button('Upload', () => upload.click()).disabled(() => busy.value),
      Button('Open', () => { const entry = selected(); if (entry) open(entry) }).hidden(() => !selected() || selected()!.kind === 'other'),
      Link('Download', downloadURL, { download: true }),
      Button('Delete', () => showDialog('delete'), { role: 'destructive' }).hidden(() => !selected()),
      Button('Paste', () => void pasteInto(directory.value)).hidden(() => !clipboard.value),
      Menu('Actions', () => { const entry = selected(); return entry ? itemActions(entry) : [] }).hidden(() => !selected()),
      new View(() => upload),
    ).accessibilityLabel('File actions').attribute('role', 'toolbar')
      .frame({ maxWidth: Infinity, alignment: 'leading' }).padding(12, 'horizontal').padding(8, 'bottom'),
    Table(() => entries.value, {
      id: entry => entry.path,
      // Selecting a row replaces any earlier status message, as select() does.
      selection: { get: () => selectedPath.value, set: path => { selectedPath.value = path; message.value = undefined } },
      onOpen: open,
      label: () => `${location.value} files`,
      empty: 'This folder is empty.',
      columns: [
        TableColumn<Entry>('Name', entry => Label(entry.name, { systemImage: entry.kind === 'folder' ? 'folder' : 'doc' }).className(`os-entry-${entry.kind}`), { width: '58%' }),
        TableColumn<Entry>('Modified', entry => modifiedDate.format(new Date(entry.modified)), { width: '27%' }),
        TableColumn<Entry>('Size', entry => entry.kind === 'file' ? fileSize(entry.size) : '—', { alignment: 'trailing' }),
      ],
      row: (view, entry) => {
        let row = entry.kind === 'other' ? view : view.onDrag(dragType, () => {
          if (busy.value || dialog.value) return undefined
          listing?.abort()
          drag = { entry, location: location.value, operation: 'move' }
          dragging.value = true
          return 'move'
        }, finishDrag)
        if (entry.kind === 'folder') row = dropOn(row, () => ({ folder: entry.path, location: location.value }))
        return row
      },
    }).frame({ maxWidth: Infinity, maxHeight: Infinity }),
    Text(statusText)
      .foregroundStyle(() => message.value?.error ? errorColor : Color.secondary)
      .accessibilityAddTraits('updatesFrequently')
      .className('os-status')
      .frame({ maxWidth: Infinity, alignment: 'leading' }),
  )
    .contextMenu(clicked => {
      if (clicked.closest('input, select, textarea, [contenteditable=true]')) return []
      const row = clicked.closest<HTMLElement>('tr[data-id]')
      const entry = entries.value.find(item => item.path === row?.dataset.id)
      if (entry) {
        select(entry)
        return itemActions(entry)
      }
      return folderActions()
    }, 'Files')
    .sheet({ get: () => dialog.value !== undefined, set: open => { if (!open) dialog.value = undefined } }, nameSheet,
      { interactiveDismissDisabled: () => busy.value })

  const view = NavigationSplitView({ sidebar, detail }).className('os-surface os-files-split')
  const { dispose } = mountView(host, view)

  const noSelection = () => !selected() || busy.value || editingText()
  const commands = [
    CommandMenu('File',
      Button('New File…', () => showDialog('file')).disabled(() => busy.value),
      Button('New Folder…', () => showDialog('folder')).keyboardShortcut('n', ['shift', 'command']).disabled(() => busy.value),
      Button('Upload…', () => upload.click()).disabled(() => busy.value),
      Divider(),
      Button('Open', () => { const entry = selected(); if (entry) open(entry) }).keyboardShortcut('o').disabled(() => !selected() || selected()!.kind === 'other'),
      Button('Download', () => { const entry = selected(); if (entry) download(entry) }).disabled(() => selected()?.kind !== 'file'),
      Divider(),
      Button('Rename…', () => showDialog('rename')).keyboardShortcut('F2', []).disabled(noSelection),
      Button('Delete…', () => showDialog('delete'), { role: 'destructive' }).keyboardShortcut('Backspace').disabled(noSelection),
      Divider(),
      Button('Refresh', () => void navigate(directory.value)),
      Button('Open Terminal', () => context.openApp('terminal')),
    ),
    CommandMenu('Edit',
      Button('Cut', () => { const entry = selected(); if (entry) remember(entry, 'move') }).keyboardShortcut('x').disabled(noSelection),
      Button('Copy', () => { const entry = selected(); if (entry) remember(entry, 'copy') }).keyboardShortcut('c').disabled(noSelection),
      Button('Paste', () => void pasteInto(directory.value)).keyboardShortcut('v').disabled(() => !clipboard.value || busy.value || editingText()),
      Divider(),
      Button('Select All', () => document.execCommand('selectAll')),
    ),
  ]

  async function refreshLocations() {
    if (locationsState) return
    locationsState = 'loading'
    try {
      const next = await request<string[]>('/api/locations', { signal: lifetime.signal })
      if (disposed) return
      locations.value = [...new Set(['Workspace', ...next])]
      locationsState = 'loaded'
    } catch {
      locationsState = undefined
    }
  }
  void navigate('.')
  void refreshLocations()
  function refreshVisible() {
    if (disposed || busy.value || drag || dialog.value || document.hidden || !host.getClientRects().length) return
    void navigate(directory.value, true)
    void refreshLocations()
  }
  onResume(refreshVisible, lifetime.signal)
  const refreshTimer = window.setInterval(refreshVisible, 4_000)

  return {
    commands,
    canClose: () => !busy.value,
    activate: refreshVisible,
    dispose() {
      disposed = true
      lifetime.abort()
      finishDrag()
      listing?.abort()
      window.clearInterval(refreshTimer)
      dispose()
    },
  }
}

function validName(name: string) {
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/\u0000]/u.test(name)
}

function join(directory: string, name: string) { return directory === '.' ? name : `${directory}/${name}` }

function parent(directory: string) { return directory.split('/').slice(0, -1).join('/') || '.' }

function duplicateName(entry: Entry, entries: Entry[]) {
  const extensionAt = entry.kind === 'file' ? entry.name.lastIndexOf('.') : -1
  const stem = extensionAt > 0 ? entry.name.slice(0, extensionAt) : entry.name
  const extension = extensionAt > 0 ? entry.name.slice(extensionAt) : ''
  const names = new Set(entries.map(item => item.name))
  let name = `${stem} copy${extension}`
  for (let i = 2; names.has(name); i++) name = `${stem} copy ${i}${extension}`
  return name
}

function fileSize(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

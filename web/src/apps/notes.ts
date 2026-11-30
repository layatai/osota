import { APIError, json, request, withQuery, type AppContext, type AppInstance } from '../shared'
import {
  Button, Color, CommandMenu, ContentUnavailableView, Divider, HStack, Image, List, mount as mountView,
  NavigationSplitView, Picker, Spacer, state, Text, TextEditor, TextField, VStack,
} from '../ui'

type Note = { id: string; title: string; body: string; updated: string; version: string }
const notesURL = '/api/notes'
const noteDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export function mount(host: HTMLElement, _context: AppContext): AppInstance {
  const items = state<Note[]>([])
  const current = state<Note | undefined>(undefined)
  const title = state('')
  const body = state('')
  const busy = state(false)
  const conflicted = state(false)
  const message = state<{ text: string; error: boolean } | undefined>(undefined)
  const confirmingDelete = state(false)
  const titleFocused = state(false)
  let loadController: AbortController | undefined

  const dirty = () => !!current.value && (title.value !== current.value.title || body.value !== current.value.body)
  const canSave = () => !busy.value && dirty() && !conflicted.value
  const statusText = () => message.value?.text ?? (current.value ? dirty() ? 'Unsaved changes' : current.value.id ? 'Saved' : '' : '')

  function select(note: Note | undefined) {
    current.value = note
    title.value = note?.title ?? ''
    body.value = note?.body ?? ''
    conflicted.value = false
  }

  function canClose() {
    return !busy.value && (!dirty() || window.confirm('Discard your unsaved note changes?'))
  }

  async function run(progress: string, work: () => Promise<void>) {
    busy.value = true
    message.value = { text: progress, error: false }
    let failure: string | undefined
    try {
      await work()
    } catch (error) {
      if (error instanceof APIError && error.status === 409) conflicted.value = true
      failure = errorText(error)
    } finally {
      busy.value = false
      message.value = failure ? { text: failure, error: true } : undefined
    }
  }

  async function load() {
    loadController?.abort()
    const controller = new AbortController()
    loadController = controller
    await run('Loading notes…', async () => {
      const next = await request<Note[]>(notesURL, { signal: controller.signal })
      if (controller.signal.aborted) return
      items.value = next
      select(next.find(item => item.id === current.value?.id) ?? next[0])
    }).catch(() => {})
  }

  async function saveNote(asCopy = false) {
    const note = current.value
    if (!note || busy.value || (!asCopy && !canSave())) return
    await run('Saving note…', async () => {
      const saved = await request<Note>(notesURL, json('PUT', {
        id: asCopy ? '' : note.id,
        version: asCopy ? '' : note.version,
        title: title.value,
        body: body.value,
      }))
      items.value = [saved, ...items.value.filter(item => item.id !== saved.id)]
      select(saved)
    })
  }

  async function deleteNote() {
    const note = current.value
    if (!note?.id || busy.value) return
    await run('Deleting note…', async () => {
      await request(withQuery(notesURL, { id: note.id, version: note.version }), { method: 'DELETE' })
      items.value = items.value.filter(item => item.id !== note.id)
      select(items.value[0])
    })
  }

  function create() {
    if (!canClose()) return
    select({ id: '', version: '', title: '', body: '', updated: '' })
    titleFocused.value = true
  }
  const refresh = () => { if (canClose()) void load() }

  const sidebar = VStack({ alignment: 'leading', spacing: 8 },
    HStack(
      Text('All notes').font('headline'),
      Spacer(),
      Button(Image({ systemName: 'arrow.clockwise' }), refresh)
        .buttonStyle('plain').accessibilityLabel('Refresh notes').help('Refresh notes').disabled(() => busy.value),
    ).frame({ maxWidth: Infinity }).padding(4, 'horizontal'),
    List(() => items.value, note =>
      Button(VStack({ alignment: 'leading', spacing: 2 },
        Text(note.title).fontWeight(600).lineLimit(1),
        Text(noteDate.format(new Date(note.updated))).font('caption').foregroundStyle(Color.secondary),
      ), () => { if (note.id !== current.value?.id && canClose()) select(note) })
        .buttonStyle('plain')
        .accessibilityAddTraits('isSelected', () => note.id === current.value?.id)
        .className('os-note-select'),
    ).accessibilityLabel('Saved notes').frame({ maxWidth: Infinity, maxHeight: Infinity }),
    Button('New note', create).buttonStyle('borderedProminent').disabled(() => busy.value).frame({ maxWidth: Infinity }),
  ).padding(8)

  const detail = VStack({ spacing: 0 },
    HStack({ spacing: 4 },
      // Narrow windows hide the sidebar; this picker keeps every note reachable (see apps.css).
      Picker('Note', {
        get: () => current.value?.id ?? '',
        set: id => { const note = items.value.find(item => item.id === id); if (note && note.id !== current.value?.id && canClose()) select(note) },
      }, () => [
        ...(current.value && !current.value.id ? [{ value: '', label: title.value || 'New note' }] : []),
        ...items.value.map(note => ({ value: note.id, label: note.title })),
      ]).className('os-note-picker'),
      Text(() => current.value?.updated ? noteDate.format(new Date(current.value.updated)) : 'New note')
        .foregroundStyle(Color.secondary).frame({ maxWidth: Infinity, alignment: 'leading' }),
      Button('Delete', () => { confirmingDelete.value = true }, { role: 'destructive' })
        .hidden(() => !current.value?.id).disabled(() => busy.value),
      Button('Save', () => void saveNote()).buttonStyle('borderedProminent').disabled(() => !canSave()),
    ).frame({ maxWidth: Infinity, minHeight: 40 }).padding(12, 'horizontal').hidden(() => !current.value),
    HStack({ spacing: 8 },
      Text('This note changed elsewhere. Your draft is still here.').accessibilityAddTraits('updatesFrequently'),
      Spacer(),
      Button('Save a copy', () => void saveNote(true)).disabled(() => busy.value),
    ).className('os-conflict').frame({ maxWidth: Infinity }).hidden(() => !conflicted.value),
    Divider().hidden(() => !current.value),
    ContentUnavailableView('No note selected', { systemImage: 'note.text', description: 'Create a note to get started.' })
      .hidden(() => !!current.value),
    VStack({ alignment: 'leading', spacing: 0 },
      TextField('Untitled note', title.binding)
        .className('os-note-title').focused(titleFocused.binding).readOnly(() => busy.value)
        .modifier(e => { (e as HTMLInputElement).maxLength = 125; return e }),
      TextEditor(body.binding, { label: 'Note contents' })
        .className('os-note-body').readOnly(() => busy.value).frame({ maxWidth: Infinity, maxHeight: Infinity }),
    ).className('os-note-fields').frame({ maxWidth: Infinity, maxHeight: Infinity }).hidden(() => !current.value),
    Text(statusText)
      .foregroundStyle(() => message.value?.error ? '#8a3f34' : Color.secondary)
      .accessibilityAddTraits('updatesFrequently')
      .className('os-status')
      .frame({ maxWidth: Infinity, alignment: 'leading' }),
  ).frame({ maxWidth: Infinity, maxHeight: Infinity })
    .confirmationDialog(() => `Delete “${current.value?.title ?? ''}”?`, confirmingDelete.binding, () => [
      Button('Cancel', () => {}, { role: 'cancel' }),
      Button('Delete', () => void deleteNote(), { role: 'destructive' }).buttonStyle('borderedProminent'),
    ], 'This note will be removed. This cannot be undone.')

  const view = NavigationSplitView({ sidebar, detail, sidebarWidth: 'clamp(140px, 35%, 220px)' }).className('os-surface')
  const { dispose } = mountView(host, view)

  const commands = [
    CommandMenu('File',
      Button('New Note', create).disabled(() => busy.value),
      Button('Save', () => void saveNote()).keyboardShortcut('s').disabled(() => !canSave()),
      Button('Save a Copy', () => void saveNote(true)).disabled(() => busy.value || !current.value),
      Divider(),
      Button('Delete Note…', () => { confirmingDelete.value = true }, { role: 'destructive' }).disabled(() => busy.value || !current.value?.id),
      Divider(),
      Button('Refresh', refresh).disabled(() => busy.value),
    ),
  ]

  void load()
  return { commands, canClose, dispose() { loadController?.abort(); dispose() } }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The note operation failed.'
}

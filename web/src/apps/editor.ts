import { APIError, json, request, withQuery, type AppContext, type AppInstance } from '../shared'
import {
  Button, Color, CommandMenu, ContentUnavailableView, Divider, HStack, mount as mountView, Spacer, state, Text,
  TextEditor, TextField, VStack, type TextSelection,
} from '../ui'

type TextDocument = { content: string; version: string }
const fileURL = (path: string, location: string) => withQuery('/api/file', { path, location })
const errorColor = '#8a3f34'

export function mount(host: HTMLElement, context: AppContext): AppInstance {
  const path = state('')
  const location = state('Workspace')
  const baseline = state<TextDocument | undefined>(undefined)
  const text = state('')
  const selection = state<TextSelection>({ start: 0, end: 0 })
  const busy = state(false)
  const conflicted = state(false)
  const message = state<{ text: string; error: boolean } | undefined>(undefined)
  const focused = state(false)
  const copying = state(false)
  const copyPath = state('')
  const copyError = state('')
  let operation: AbortController | undefined
  let inspecting = false
  let disposed = false

  const editing = () => !!baseline.value
  const dirty = () => !!baseline.value && baseline.value.content !== text.value
  const canSave = () => editing() && dirty() && !busy.value && !conflicted.value
  const say = (text: string, error = false) => { message.value = { text, error } }

  function canClose() {
    return !busy.value && (!dirty() || window.confirm('Discard your unsaved changes?'))
  }

  function setFile(nextPath: string, nextLocation: string, next: TextDocument) {
    path.value = nextPath
    location.value = nextLocation
    baseline.value = next
    text.value = next.content
    conflicted.value = false
  }

  async function load(nextPath: string, nextLocation: string) {
    operation?.abort()
    const controller = new AbortController()
    operation = controller
    busy.value = true
    say('Opening file…')
    let failure: string | undefined
    try {
      const next = await request<TextDocument>(fileURL(nextPath, nextLocation), { signal: controller.signal })
      if (!controller.signal.aborted) setFile(nextPath, nextLocation, next)
    } catch (error) {
      if (!controller.signal.aborted) failure = errorText(error)
    } finally {
      if (operation === controller && !disposed) {
        busy.value = false
        message.value = failure ? { text: failure, error: true } : undefined
        if (!failure) {
          selection.value = { start: 0, end: 0 }
          focused.value = true
        }
      }
    }
  }

  async function saveFile() {
    const base = baseline.value
    if (!base || !canSave()) return
    busy.value = true
    say('Saving…')
    let failure: string | undefined
    try {
      baseline.value = await request<TextDocument>(fileURL(path.value, location.value), json('PUT', { content: text.value, version: base.version }))
    } catch (error) {
      if (error instanceof APIError && error.status === 409) {
        conflicted.value = true
        failure = 'File changed on disk'
      } else failure = errorText(error)
    } finally {
      busy.value = false
      message.value = failure ? { text: failure, error: true } : undefined
    }
  }

  async function checkDisk() {
    const expected = baseline.value
    if (disposed || busy.value || inspecting || conflicted.value || !expected || document.hidden || !host.getClientRects().length) return
    const checkedPath = path.value
    const checkedLocation = location.value
    const unchanged = () => !disposed && !busy.value && baseline.value === expected && path.value === checkedPath && location.value === checkedLocation
    inspecting = true
    try {
      const next = await request<TextDocument>(fileURL(checkedPath, checkedLocation))
      if (!unchanged() || next.version === expected.version) return
      if (dirty()) {
        conflicted.value = true
        say('File changed on disk', true)
      } else {
        const { start, end } = selection.value
        setFile(checkedPath, checkedLocation, next)
        // A fresh object, so the State notifies and the TextEditor restores the caret
        // that the new text moved to the end.
        selection.value = { start, end }
        say('Updated from disk')
      }
    } catch (error) {
      if (unchanged() && error instanceof APIError && (error.status === 404 || error.status === 415)) {
        conflicted.value = true
        say('File is no longer available as text', true)
      }
    } finally {
      inspecting = false
    }
  }

  function reload() {
    if (path.value && canClose()) void load(path.value, location.value)
  }

  function startCopy() {
    if (!editing()) return
    const current = path.value
    const suffix = current.lastIndexOf('.')
    copyPath.value = suffix > current.lastIndexOf('/') + 1 ? `${current.slice(0, suffix)}-copy${current.slice(suffix)}` : `${current}-copy`
    copyError.value = ''
    copying.value = true
  }

  async function saveCopy() {
    const destination = copyPath.value.trim()
    if (!destination || busy.value) return
    busy.value = true
    copyError.value = ''
    try {
      const saved = await request<TextDocument>(fileURL(destination, location.value), json('PUT', { content: text.value, version: '' }))
      setFile(destination, location.value, saved)
      message.value = undefined
      copying.value = false
      focused.value = true
    } catch (error) {
      copyError.value = errorText(error)
    } finally {
      busy.value = false
    }
  }

  const position = () => {
    if (!editing()) return ''
    const before = text.value.slice(0, selection.value.start)
    return `Ln ${before.split('\n').length}, Col ${before.length - before.lastIndexOf('\n')} · UTF-8`
  }
  const statusText = () => message.value?.text ?? (editing() ? dirty() ? 'Unsaved changes' : 'Saved' : '')

  const copySheet = () => VStack({ alignment: 'leading', spacing: 12 },
    Text('Save a copy').font('title2').accessibilityAddTraits('isHeader'),
    VStack({ alignment: 'leading', spacing: 4 },
      Text('File path').fontWeight(600),
      TextField('File path', copyPath.binding).onSubmit(() => void saveCopy()).frame({ maxWidth: Infinity }),
    ).frame({ maxWidth: Infinity }),
    Text(() => copyError.value).foregroundStyle(errorColor).hidden(() => !copyError.value),
    HStack({ spacing: 8 },
      Spacer(),
      Button('Cancel', () => { copying.value = false }, { role: 'cancel' }).disabled(() => busy.value),
      Button('Save copy', () => void saveCopy()).buttonStyle('borderedProminent').disabled(() => busy.value || !copyPath.value.trim()),
    ).frame({ maxWidth: Infinity }),
  ).padding(16)

  const view = VStack({ spacing: 0 },
    HStack({ spacing: 4 },
      VStack({ alignment: 'leading', spacing: 0 },
        Text(() => path.value.split('/').at(-1) || 'Text Editor').font('title2').lineLimit(1),
        Text(() => `${location.value}/${path.value}`).font('caption').foregroundStyle(Color.secondary).lineLimit(1).hidden(() => !path.value),
      ).frame({ maxWidth: Infinity, alignment: 'leading' }),
      Button('Open Files', () => context.openApp('files')),
      Button('Save', () => void saveFile()).buttonStyle('borderedProminent').disabled(() => !canSave()),
    ).frame({ maxWidth: Infinity, minHeight: 40 }).padding(12, 'horizontal'),
    HStack({ spacing: 4 },
      Text('This file changed on disk. Your draft is still here.').accessibilityAddTraits('updatesFrequently'),
      Spacer(),
      Button('Reload file', reload).disabled(() => busy.value),
      Button('Save a copy', startCopy).disabled(() => busy.value),
    ).className('os-conflict').frame({ maxWidth: Infinity }).hidden(() => !conflicted.value),
    Divider(),
    ContentUnavailableView('No file open', { systemImage: 'doc.text', description: 'Open a file to edit it.' }).hidden(editing),
    TextEditor(text.binding, { selection: selection.binding, label: 'File contents' })
      .focused(focused.binding)
      .readOnly(() => busy.value && !copying.value)
      .hidden(() => !editing())
      .frame({ maxWidth: Infinity, maxHeight: Infinity }),
    HStack({ spacing: 8 },
      Text(statusText).foregroundStyle(() => message.value?.error ? errorColor : Color.secondary).accessibilityAddTraits('updatesFrequently'),
      Spacer(),
      Text(position).monospaced(),
    ).className('os-status').frame({ maxWidth: Infinity }),
  )
    .sheet(copying.binding, copySheet, { interactiveDismissDisabled: () => busy.value })
    .className('os-surface os-editor')

  const { dispose } = mountView(host, view)
  const refreshTimer = window.setInterval(() => void checkDisk(), 2_000)

  const commands = [
    CommandMenu('File',
      Button('Open Files…', () => context.openApp('files')),
      Divider(),
      Button('Save', () => void saveFile()).keyboardShortcut('s').disabled(() => !canSave()),
      Button('Save a Copy…', startCopy).keyboardShortcut('s', ['shift', 'command']).disabled(() => busy.value || !editing()),
      Button('Reload from Disk', reload).disabled(() => busy.value || !editing()),
    ),
  ]

  return {
    commands,
    openFile(nextPath, nextLocation = 'Workspace') {
      if ((nextPath !== path.value || nextLocation !== location.value) && canClose()) void load(nextPath, nextLocation)
    },
    activate() { void checkDisk() },
    canClose,
    dispose() {
      disposed = true
      operation?.abort()
      window.clearInterval(refreshTimer)
      dispose()
    },
  }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The file operation failed.'
}

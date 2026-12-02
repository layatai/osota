import { APIError, json, request, type AppContext, type AppInstance } from '../shared'
import { Button, Color, CommandMenu, ContentUnavailableView, Divider, ForEach, HStack, Link, mount as mountView, Picker, ScrollView, SecureField, Spacer, state, Text, TextEditor, TextField, Toggle, VStack } from '../ui'
import { cancelPi, initialPiState, reducePiEvents, userPrompt, type PiApproval, type PiEvent } from './pi-state'
import './pi.css'

export function mount(host: HTMLElement, _context: AppContext): AppInstance {
 const session = state('')
 const chat = state(initialPiState())
 const draft = state('')
 const starting = state(false)
 const pendingApproval = state('')
 const showConnection = state(false)
 const showThinking = state(false)
 const provider = state('mock')
 const access = state('')
 const account = state('')
 const lifetime = new AbortController()
 let cursor = 0
 let disposed = false
 let log: HTMLElement | undefined

 const busy = () => starting.value || chat.value.active || chat.value.working || chat.value.stopping
 const unavailable = () => !session.value || chat.value.closed
 const options = () => ({ signal: lifetime.signal, cache: 'no-store' as const })
 function failure(error: unknown) {
  if (disposed) return
  const fatal = error instanceof APIError && [404, 503].includes(error.status)
  chat.value = { ...chat.value, working: false, status: error instanceof Error ? error.message : 'Pi request failed', closed: chat.value.closed || fatal }
 }
 async function command(value: Record<string, unknown>) {
  if (!session.value || disposed) return
  await request(`/api/pi/sessions/${session.value}/commands`, { ...json('POST', value), ...options() })
 }
 function scrollIfNearBottom(wasNearBottom: boolean) {
  if (wasNearBottom) requestAnimationFrame(() => { if (!disposed && log) log.scrollTop = log.scrollHeight })
 }
 async function poll(id: string) {
  while (!disposed && session.value === id && !chat.value.closed) {
   try {
    const result = await request<{ events: { seq: number; event: PiEvent }[]; cursor: number; closed: boolean }>(`/api/pi/sessions/${id}/events?after=${cursor}`, { ...options(), signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]) })
    if (disposed || session.value !== id) return
    const nearBottom = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 64
    if (result.events.length) chat.value = reducePiEvents(chat.value, result.events.map(e => e.event))
    cursor = result.cursor
    if (result.closed) chat.value = { ...chat.value, closed: true, active: false, approvals: [] }
    scrollIfNearBottom(nearBottom)
   } catch (error) {
    if (disposed || session.value !== id) return
    failure(error)
    chat.value = { ...chat.value, closed: true, active: false, approvals: [], status: `${chat.value.status} · Start a new session to recover.` }
    return
   }
   await new Promise(resolve => setTimeout(resolve, chat.value.active || chat.value.working || chat.value.stopping ? 100 : 500))
  }
 }
 async function destroy(id: string) {
  if (id) await request(`/api/pi/sessions/${id}`, { method: 'DELETE', keepalive: true }).catch(() => {})
 }
 async function start() {
  if (starting.value || disposed) return
  starting.value = true
  const previous = session.value
  session.value = ''; cursor = 0; chat.value = initialPiState(); access.value = ''; account.value = ''; provider.value = 'mock'
  await destroy(previous)
  try {
   const result = await request<{ id: string }>('/api/pi/sessions', { method: 'POST', ...options() })
   if (disposed) { await destroy(result.id); return }
   session.value = result.id
   void poll(result.id)
  } catch (error) { failure(error) }
  finally { if (!disposed) starting.value = false }
 }
 function reset() {
  if ((chat.value.messages.length || busy()) && !window.confirm('Discard this Pi conversation and its credentials? Any active request will be stopped.')) return
  void start()
 }
 async function submit() {
  const text = draft.value
  if (unavailable() || busy() || !text.trim() || !chat.value.models.length) return
  draft.value = ''; chat.value = userPrompt(chat.value, text)
  scrollIfNearBottom(true)
  try { await command({ op: 'prompt', text }) }
  catch (error) {
   draft.value = text; chat.value = { ...chat.value, active: false }; failure(error)
   if (!(error instanceof APIError)) chat.value = { ...chat.value, closed: true, status: 'Prompt delivery is uncertain. Start a new session before retrying.' }
  }
 }
 async function stop() {
  if (unavailable()) return
  chat.value = cancelPi(chat.value)
  try { await command({ op: 'stop' }) }
  catch (error) { failure(error); chat.value = { ...chat.value, closed: true, active: false, status: 'Stop delivery failed. Start a new session to terminate the old runtime.' } }
 }
 async function choose(value: Record<string, unknown>) {
  if (busy() || unavailable()) return
  chat.value = { ...chat.value, working: true, canceled: false, status: 'Updating native runtime…' }
  try { await command(value) } catch (error) { failure(error) }
 }
 async function approve(approval: PiApproval, allow: boolean) {
  if (pendingApproval.value || chat.value.canceled) return
  pendingApproval.value = approval.id
  try {
   await command({ op: 'approve', request_id: approval.request_id, id: approval.id, allow })
   chat.value = { ...chat.value, approvals: chat.value.approvals.filter(a => a.id !== approval.id), status: allow ? 'Running approved echo…' : 'Tool denied' }
  } catch (error) { failure(error) }
  finally { pendingApproval.value = '' }
 }
 async function connect() {
  const connection = { op: 'connect', provider: provider.value, ...(provider.value !== 'mock' ? { access_token: access.value } : {}), ...(provider.value === 'codex' ? { account_id: account.value } : {}) }
  access.value = ''; account.value = ''; showConnection.value = false
  chat.value = { ...chat.value, models: [] }
  await choose(connection)
 }

 const connection = () => VStack({ alignment: 'leading', spacing: 12 },
  Text('Connection').font('headline'),
  Text('Credentials are sent over your private Osota connection and held only in this native session. They are not saved. Closing or resetting the session forgets them.').foregroundStyle(Color.secondary),
  Picker('Provider', provider.binding, [{ value: 'mock', label: 'Offline mock · no credentials' }, { value: 'openai', label: 'OpenAI Responses' }, { value: 'codex', label: 'Codex Responses' }]),
  SecureField('API key or access token', access.binding).attribute('autocomplete', 'off').attribute('spellcheck', 'false').hidden(() => provider.value === 'mock'),
  TextField('ChatGPT account ID', account.binding).attribute('autocomplete', 'off').hidden(() => provider.value !== 'codex'),
  Text('Live providers require your own valid credentials. OAuth sign-in and refresh are not integrated here. Only echo is available; no shell or file access.').foregroundStyle(Color.secondary),
  HStack(Spacer(), Button('Cancel', () => { access.value = ''; showConnection.value = false }), Button('Connect', () => void connect()).buttonStyle('borderedProminent').disabled(() => busy() || (provider.value !== 'mock' && !access.value) || (provider.value === 'codex' && !account.value))),
 ).padding(16).className('os-pi-connection')

 const view = VStack({ alignment: 'leading', spacing: 0 },
  HStack({ spacing: 8 },
   Picker('Pi model', { get: () => chat.value.model, set: model => void choose({ op: 'select', model }) }, () => chat.value.models.map(m => m.id)).disabled(() => busy() || unavailable()),
   Picker('Thinking effort', { get: () => chat.value.effort, set: effort => void choose({ op: 'select', effort }) }, () => chat.value.models.find(m => m.id === chat.value.model)?.efforts ?? []).disabled(() => busy() || unavailable()),
   Spacer(),
   Button('Connection…', () => { showConnection.value = true }).disabled(() => busy() || unavailable()),
   Button('New Session', reset).disabled(() => starting.value),
  ).padding(8).className('os-pi-toolbar').frame({ maxWidth: Infinity }),
  ScrollView('vertical',
   ContentUnavailableView('Pi on your desktop', { description: () => session.value ? 'Shared native Rust runtime · session-only chat. Try “Hello 世界 🦀” or “/echo hello” to exercise tool approval without a provider account.' : chat.value.status }).hidden(() => chat.value.messages.length > 0),
   Link('Pi Native setup guide', 'https://github.com/layatai/osota/blob/main/docs/pi-native.md').hidden(() => !!session.value),
   Text('Earlier displayed text was trimmed. The native conversation is unchanged.').foregroundStyle(Color.secondary).hidden(() => !chat.value.trimmed),
   ForEach(() => chat.value.messages.filter(m => m.role !== 'thinking' || showThinking.value), m => VStack({ alignment: 'leading', spacing: 4 },
    Text(m.role === 'user' ? 'You' : m.role === 'thinking' ? 'Thinking' : m.role === 'tool' ? 'Host tool' : 'Pi').font('caption').foregroundStyle(Color.secondary),
    Text(m.text).className('os-pi-message-text'),
   ).className(`os-pi-message os-pi-message--${m.role}`)),
  ).className('os-pi-log').frame({ maxWidth: Infinity, maxHeight: Infinity }).accessibilityLabel('Pi conversation').modifier(el => { log = el; return el }),
  VStack({ alignment: 'leading', spacing: 8 },
   ForEach(() => chat.value.approvals, a => VStack({ alignment: 'leading', spacing: 8 },
    Text(`Allow ${a.name}?`).font('headline'), Text(JSON.stringify(a.arguments, null, 2)).monospaced().className('os-pi-arguments'),
    HStack(Text('Untrusted tool arguments · echo only').foregroundStyle(Color.secondary), Spacer(),
     Button('Deny', () => void approve(a, false)).disabled(() => !!pendingApproval.value || chat.value.canceled),
     Button('Allow', () => void approve(a, true)).buttonStyle('borderedProminent').disabled(() => !!pendingApproval.value || chat.value.canceled)),
   ).padding(12).className('os-pi-approval')),
  ).className('os-pi-approvals').frame({ maxWidth: Infinity }),
  VStack({ alignment: 'leading', spacing: 8 },
   TextEditor(draft.binding, { label: 'Message Pi' }).attribute('placeholder', 'Message Pi… (⌘↩ or Ctrl+Enter to send)').attribute('maxlength', '32768').attribute('rows', '3').className('os-pi-composer')
    .onKeyPress(({ key, event }) => { if (key === 'Enter' && (event.metaKey || event.ctrlKey)) { void submit(); return 'handled' }; return 'ignored' }),
   HStack({ spacing: 8 },
    Toggle('Show thinking', showThinking.binding), Spacer(),
    Button('Stop', () => void stop()).disabled(() => unavailable() || (!chat.value.active && !chat.value.working) || chat.value.canceled),
    Button('Send', () => void submit()).buttonStyle('borderedProminent').disabled(() => unavailable() || busy() || !draft.value.trim() || !chat.value.models.length),
   ).frame({ maxWidth: Infinity }),
  ).padding(8).className('os-pi-input').frame({ maxWidth: Infinity }),
  HStack({ spacing: 8 },
   Text(() => chat.value.status).accessibilityAddTraits('updatesFrequently').className('os-pi-status-text'), Spacer(),
   Text(() => chat.value.usage).className('os-pi-usage'),
  ).padding(8, 'horizontal').className('os-pi-status').frame({ maxWidth: Infinity }),
 ).className('os-surface os-pi')
  .sheet(showConnection.binding, connection)
  .onChange(() => showConnection.value, shown => { if (!shown) { access.value = ''; account.value = '' } })

 const mounted = mountView(host, view)
 void start()
 return {
  commands: [CommandMenu('Session', Button('New Session', reset).disabled(() => starting.value), Button('Connection…', () => { showConnection.value = true }).disabled(() => busy() || unavailable()), Button('Reload Models', () => void choose({ op: 'discover' })).disabled(() => busy() || unavailable()), Divider(), Button('Stop', () => void stop()).keyboardShortcut('.', ['command']).disabled(() => unavailable() || (!chat.value.active && !chat.value.working)))],
  activate() { host.querySelector<HTMLTextAreaElement>('[aria-label="Message Pi"]')?.focus({ preventScroll: true }) },
  canClose() { return !chat.value.messages.length || window.confirm('Close Pi and discard this conversation and its credentials?') },
  dispose() { disposed = true; lifetime.abort(); access.value = ''; account.value = ''; void destroy(session.value); mounted.dispose() },
 }
}

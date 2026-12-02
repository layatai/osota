// Presentation only. Pi Native owns conversation history, provider requests,
// model validation, tool scheduling, approvals and cancellation.
export type PiEvent = { type: string; [key: string]: unknown }
export type PiModel = { id: string; efforts: string[] }
export type PiMessage = { id: string; role: 'user' | 'assistant' | 'thinking' | 'tool'; text: string }
export type PiApproval = { request_id: number; id: string; name: string; arguments: unknown }
export type PiState = {
 messages: PiMessage[]; approvals: PiApproval[]; models: PiModel[]; model: string; effort: string
 active: boolean; working: boolean; stopping: boolean; canceled: boolean; closed: boolean; status: string; trimmed: boolean
 turn: number; serial: number; usage: string
}
export function initialPiState(): PiState {
 return { messages: [], approvals: [], models: [], model: '', effort: '', active: false, working: false, stopping: false, canceled: false, closed: false, status: 'Starting native runtime…', trimmed: false, turn: 0, serial: 0, usage: '' }
}
export function userPrompt(previous: PiState, text: string): PiState {
 return { ...previous, messages: [...previous.messages, { id: `user-${previous.serial}`, role: 'user', text }], serial: previous.serial + 1, active: true, stopping: false, canceled: false, approvals: [], status: 'Working…' }
}
export function cancelPi(previous: PiState): PiState {
 return { ...previous, canceled: true, stopping: true, working: false, approvals: [], status: 'Stopping…' }
}
export function reducePiEvents(previous: PiState, events: PiEvent[]): PiState {
 const s = { ...previous, messages: previous.messages.map(m => ({ ...m })), approvals: [...previous.approvals] }
 for (const e of events) {
  switch (e.type) {
   case 'state': {
    const models = Array.isArray(e.models) ? e.models : []
    s.models = models.filter((m): m is PiModel => typeof m?.id === 'string' && Array.isArray(m.efforts))
    s.model = typeof (e.model as PiModel)?.id === 'string' ? (e.model as PiModel).id : ''
    s.effort = typeof e.effort === 'string' ? e.effort : ''
    s.working = false
    if (!s.active && !s.stopping) s.status = s.models.length ? 'Ready · native runtime' : 'No models discovered'
    break
   }
   case 'agent_start': if (!s.canceled) { s.active = true; s.status = 'Working…' }; break
   case 'turn_start': if (!s.canceled) s.turn = Number(e.request_id); break
   case 'text_delta': case 'thinking_delta': {
    if (s.canceled || typeof e.delta !== 'string') break
    const role = e.type === 'text_delta' ? 'assistant' : 'thinking'
    const id = `${role}-${s.turn}-${Number(e.index ?? 0)}`
    let m = s.messages.find(m => m.id === id)
    if (!m) { m = { id, role, text: '' }; s.messages.push(m) }
    const next = m.text + e.delta
    m.text = next.slice(0, 65536); if (next.length > m.text.length) s.trimmed = true
    break
   }
   case 'approval':
    if (!s.canceled && typeof e.id === 'string' && typeof e.request_id === 'number' && typeof e.name === 'string') {
     s.approvals = [...s.approvals.filter(a => a.id !== e.id), { id: e.id, request_id: e.request_id, name: e.name, arguments: e.arguments }]
     s.status = 'Waiting for your approval'
    }
    break
   case 'tool_end': case 'tool_cancel':
    s.approvals = s.approvals.filter(a => a.id !== e.id)
    s.messages.push({ id: `tool-${s.serial++}`, role: 'tool', text: `Tool ${e.type === 'tool_cancel' ? 'canceled' : String(e.status)}: ${String(e.id)}` })
    break
   case 'agent_end':
    s.active = false; s.approvals = []; s.status = s.stopping ? 'Stopping…' : s.canceled || e.reason === 'aborted' ? 'Stopped' : e.reason === 'error' ? s.status : `Completed${e.reason === 'length' ? ' · output limit' : ''}`
    break
   case 'auth_canceled': s.active = false; s.working = false; s.stopping = false; s.approvals = []; s.status = 'Stopped'; break
   case 'error': case 'command_error': case 'session_error':
    s.status = typeof e.code === 'string' ? e.code : 'Native runtime error'
    s.active = false; s.working = false; s.stopping = false; s.approvals = []
    if (e.type === 'session_error') s.closed = true
    break
   case 'usage': s.usage = `${Number(e.input ?? 0)} in · ${Number(e.output ?? 0)} out · ${Number(e.cache_read ?? 0)} cached`; break
  }
 }
 while (s.messages.length > 200 || s.messages.reduce((n, m) => n + m.text.length, 0) > 200000) { s.messages.shift(); s.trimmed = true }
 return s
}

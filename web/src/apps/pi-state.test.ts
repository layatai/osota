import { describe, expect, test } from 'bun:test'
import { initialPiState, reducePiEvents, userPrompt, cancelPi, type PiEvent } from './pi-state'

describe('Pi presentation projection (not an agent engine)', () => {
 test('streams Unicode, separates native turns/items and never renders provider HTML', () => {
  let s = userPrompt(initialPiState(), 'hello 世界 🦀')
  s = reducePiEvents(s, [
   { type: 'agent_start' }, { type: 'turn_start', request_id: 1 },
   { type: 'text_delta', index: 0, delta: 'Hello ' }, { type: 'text_delta', index: 0, delta: '世界 🦀 <script>' },
   { type: 'text_delta', index: 1, delta: 'second item' }, { type: 'agent_end', reason: 'stop' },
  ])
  expect(s.messages.map(m => m.text)).toEqual(['hello 世界 🦀', 'Hello 世界 🦀 <script>', 'second item'])
  expect(s.active).toBe(false)
  expect(s.status).toBe('Completed')
  expect(s.messages[1]?.role).toBe('assistant')
 })
 test('Stop suppresses buffered approvals/deltas until a fresh user prompt', () => {
  let s = userPrompt(initialPiState(), '/echo yes')
  s = reducePiEvents(s, [{ type: 'approval', request_id: 1, id: 'old', name: 'echo', arguments: { text: 'yes' } }])
  expect(s.approvals.length).toBe(1)
  s = cancelPi(s)
  s = reducePiEvents(s, [{ type: 'approval', request_id: 1, id: 'late', name: 'echo', arguments: {} }, { type: 'text_delta', delta: 'late' }, { type: 'auth_canceled' }])
  expect(s.approvals).toEqual([])
  expect(s.messages.map(m => m.text)).toEqual(['/echo yes'])
  expect(s.status).toBe('Stopped')
  s = userPrompt(s, 'again')
  s = reducePiEvents(s, [{ type: 'turn_start', request_id: 2 }, { type: 'text_delta', index: 0, delta: 'fresh' }])
  expect(s.messages.at(-1)?.text).toBe('fresh')
 })
 test('waits for the native Stop barrier, not an earlier agent_end', () => {
  let s = cancelPi(userPrompt(initialPiState(), 'hello'))
  s = reducePiEvents(s, [{ type: 'agent_end', reason: 'aborted' }])
  expect(s.status).toBe('Stopping…')
  s = reducePiEvents(s, [{ type: 'auth_canceled' }])
  expect(s.status).toBe('Stopped')
 })
 test('native state controls models/efforts and terminal errors clear approvals', () => {
  const s = reducePiEvents(userPrompt(initialPiState(), 'test'), [
   { type: 'state', model: { id: 'native' }, models: [{ id: 'native', efforts: ['high'] }], effort: 'high' },
   { type: 'approval', request_id: 1, id: 'a', name: 'echo', arguments: { text: 'x' } },
   { type: 'session_error', code: 'closed' },
  ])
  expect(s.model).toBe('native'); expect(s.effort).toBe('high'); expect(s.models[0]?.efforts).toEqual(['high'])
  expect(s.active).toBe(false); expect(s.closed).toBe(true); expect(s.approvals).toEqual([])
 })
 test('tool completion is not displayed as execution on denial or cancellation', () => {
  const s = reducePiEvents(initialPiState(), [{ type: 'tool_end', id: 'denied', status: 'denied' }, { type: 'tool_cancel', id: 'canceled' }])
  expect(s.messages.map(m => m.text)).toEqual(['Tool denied: denied', 'Tool canceled: canceled'])
 })
 test('ignores credential/unknown events and bounds displayed text', () => {
  const events: PiEvent[] = [{ type: 'credentials', credentials: { access_token: 'secret' } }, { type: 'untrusted_future_event', text: 'secret' }, { type: 'text_delta', index: 0, delta: 'x'.repeat(100000) }]
  const s = reducePiEvents(initialPiState(), events)
  expect(JSON.stringify(s)).not.toContain('secret')
  expect(s.messages[0]!.text.length).toBeLessThanOrEqual(65536)
  expect(s.trimmed).toBe(true)
 })
 test('does not mutate previous state or replace same-turn text with a tool result', () => {
  const before = userPrompt(initialPiState(), 'original')
  const after = reducePiEvents(before, [{ type: 'turn_start', request_id: 1 }, { type: 'text_delta', index: 0, delta: 'first' }, { type: 'turn_start', request_id: 2 }, { type: 'text_delta', index: 0, delta: 'second' }])
  expect(before.messages.length).toBe(1)
  expect(after.messages.map(m => m.text)).toEqual(['original', 'first', 'second'])
 })
})

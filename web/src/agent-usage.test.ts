import { expect, test } from 'bun:test'
import { resetLabel } from './agent-usage'

test('marks an expired cached limit without claiming a reset occurred', () => {
  const now = Date.parse('2026-12-02T12:00:00Z')
  expect(resetLabel(undefined, now)).toBe('')
  expect(resetLabel('invalid', now)).toBe('')
  expect(resetLabel('2026-12-02T12:00:00Z', now)).toBe('Reset due')
  expect(resetLabel('2026-12-02T13:00:00Z', now)).toMatch(/^Resets /)
})

import { expect, test } from 'bun:test'
import { Calculation } from './calculator'

function result(keys: string) {
  const calculation = new Calculation()
  for (const key of keys.split(' ')) calculation.press(key)
  return calculation.value
}

test('evaluates decimals and chains operations', () => {
  expect(result('0 . 1 + 0 . 2 =')).toBe('0.3')
  expect(result('6 × 5 − 2 =')).toBe('28')
  expect(result('6 × ÷ 2 =')).toBe('3')
})

test('handles clear, sign, percent, backspace, and division by zero', () => {
  expect(result('5 0 ± %')).toBe('-0.5')
  expect(result('1 2 ⌫ AC 7')).toBe('7')
  expect(result('5 ÷ 0 =')).toBe('Error')
  expect(result('5 ÷ 0 = 2')).toBe('2')
})

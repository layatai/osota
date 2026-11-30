import { type AppContext, type AppInstance } from '../shared'
import { Button, CommandMenu, Divider, LazyVGrid, mount as mountView, state, Text, VStack } from '../ui'

type Operator = '+' | '−' | '×' | '÷'

function isOperator(key: string): key is Operator {
  return key === '+' || key === '−' || key === '×' || key === '÷'
}

function format(value: number) {
  return Number.isFinite(value) ? Number(value.toPrecision(12)).toString() : 'Error'
}

export class Calculation {
  value = '0'
  private first = 0
  private operator: Operator | undefined
  private fresh = true

  get pending() { return this.operator ? `${format(this.first)} ${this.operator}` : '' }

  press(key: string) {
    if (key === 'AC') {
      this.value = '0'
      this.first = 0
      this.operator = undefined
      this.fresh = true
      return
    }
    if (/^\d$/u.test(key) || key === '.') {
      if (this.fresh || this.value === 'Error') this.value = '0'
      this.fresh = false
      if (key === '.') {
        if (!this.value.includes('.')) this.value += '.'
      } else if (this.value === '0' || this.value === '-0') {
        this.value = this.value.replace(/0$/u, key)
      } else if (this.value.length < 14) this.value += key
      return
    }
    if (this.value === 'Error') return
    if (key === '⌫') {
      if (!this.fresh) {
        const value = this.value.slice(0, -1)
        this.value = value && value !== '-' ? value : '0'
      }
      return
    }
    if (key === '±' || key === '%') {
      this.value = key === '%' ? format(Number(this.value) / 100) : this.value.startsWith('-') ? this.value.slice(1) : `-${this.value}`
      this.fresh = false
      return
    }
    if (key !== '=' && !isOperator(key)) return
    if (this.operator && (!this.fresh || key === '=')) {
      this.value = format(evaluate(this.first, this.operator, Number(this.value)))
      this.operator = undefined
    }
    if (isOperator(key) && this.value !== 'Error') {
      this.first = Number(this.value)
      this.operator = key
    }
    this.fresh = true
  }
}

function evaluate(left: number, operator: Operator, right: number) {
  switch (operator) {
    case '+': return left + right
    case '−': return left - right
    case '×': return left * right
    case '÷': return left / right
  }
}

const keys = ['AC', '±', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '.', '=']
const keyNames: Record<string, string> = { AC: 'Clear', '±': 'Change sign', '%': 'Percent', '÷': 'Divide', '×': 'Multiply', '−': 'Subtract', '+': 'Add', '.': 'Decimal point', '=': 'Equals' }
const keyboardKeys: Record<string, string> = { Escape: 'AC', Backspace: '⌫', Enter: '=', '*': '×', '/': '÷', '-': '−' }

export function mount(host: HTMLElement, _context: AppContext): AppInstance {
  const calculation = new Calculation()
  const value = state(calculation.value)
  const pending = state(calculation.pending)
  function press(key: string) {
    calculation.press(key)
    value.value = calculation.value
    pending.value = calculation.pending
  }

  const view = VStack({ spacing: 8 },
    VStack({ alignment: 'trailing', spacing: 0 },
      Text(() => pending.value).className('os-calc-pending'),
      Text(() => value.value)
        .className('os-calc-display')
        .accessibilityLabel('Calculator result')
        .accessibilityAddTraits('updatesFrequently'),
    ).frame({ maxWidth: Infinity, maxHeight: Infinity }).className('os-calc-readout'),
    LazyVGrid({ columns: 4, spacing: 4 },
      ...keys.map(key => Button(key, () => press(key))
        .buttonStyle('plain')
        .accessibilityLabel(keyNames[key] ?? key)
        .gridCellColumns(key === '0' ? 2 : 1)
        .className('os-calc-key' + (isOperator(key) || key === '=' ? ' os-calc-op' : key === 'AC' || key === '±' || key === '%' ? ' os-calc-fn' : ''))),
    ).className('os-calc-keys'),
  )
    .className('os-surface os-calculator')
    .focusable()
    .accessibilityLabel('Calculator keypad')
    .onKeyPress(({ key, event }) => {
      if (event.metaKey || event.altKey || event.ctrlKey || (key === 'Enter' && event.target instanceof HTMLButtonElement)) return 'ignored'
      const mapped = keyboardKeys[key] ?? key
      if (!keys.includes(mapped) && mapped !== '⌫') return 'ignored'
      press(mapped)
      return 'handled'
    })

  const { element, dispose } = mountView(host, view)
  const commands = [
    CommandMenu('Edit',
      Button('Copy Result', () => void navigator.clipboard.writeText(value.value)).keyboardShortcut('c'),
      Button('Paste', () => void navigator.clipboard.readText().then(text => {
        for (const key of text.trim().replace(/[*/-]/gu, k => keyboardKeys[k] ?? k)) if (keys.includes(key)) press(key)
      })).keyboardShortcut('v'),
      Divider(),
      Button('Clear', () => press('AC')),
    ),
  ]
  return { commands, activate() { if (!host.contains(document.activeElement)) element.focus() }, dispose }
}

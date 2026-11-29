import { element, type AppContext, type AppInstance } from '../shared'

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
  const app = element('div', 'os-surface os-calculator')
  app.tabIndex = 0
  app.setAttribute('aria-label', 'Calculator keypad')
  const readout = element('div', 'os-calc-readout')
  const pending = element('div', 'os-calc-pending')
  const display = element('output', 'os-calc-display', '0')
  display.setAttribute('aria-label', 'Calculator result')
  readout.append(pending, display)
  const keypad = element('div', 'os-calc-keys')
  const calculation = new Calculation()
  function press(key: string) {
    calculation.press(key)
    display.textContent = calculation.value
    pending.textContent = calculation.pending
  }
  for (const key of keys) {
    const button = element('button', 'os-calc-key', key)
    button.type = 'button'
    button.setAttribute('aria-label', keyNames[key] ?? key)
    button.classList.toggle('os-calc-op', isOperator(key) || key === '=')
    button.classList.toggle('os-calc-fn', key === 'AC' || key === '±' || key === '%')
    button.classList.toggle('os-calc-zero', key === '0')
    button.addEventListener('click', () => press(key))
    keypad.append(button)
  }
  app.append(readout, keypad)
  app.addEventListener('keydown', event => {
    if (event.metaKey || event.altKey || event.ctrlKey || (event.key === 'Enter' && event.target instanceof HTMLButtonElement)) return
    const mapped = keyboardKeys[event.key] ?? event.key
    if (!keys.includes(mapped) && mapped !== '⌫') return
    event.preventDefault()
    event.stopPropagation()
    press(mapped)
  })
  host.append(app)
  return { activate() { if (!host.contains(document.activeElement)) app.focus() } }
}

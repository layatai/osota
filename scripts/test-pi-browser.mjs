#!/usr/bin/env node
// Uses a disposable browser profile and offline native provider only. The server
// must already serve the real Bun build with an operator-installed native core.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const module = process.env.OSOTA_PLAYWRIGHT_MODULE
const { chromium } = await import(module ? pathToFileURL(path.resolve(module)).href : 'playwright')
const origin = process.env.OSOTA_PI_BROWSER_URL || 'https://127.0.0.1:8447'
assert(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(origin).hostname), 'Use a disposable loopback preview, not a live owner desktop')
const output = path.resolve(process.env.OSOTA_PI_BROWSER_OUTPUT || 'build/pi-browser')
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.OSOTA_CHROMIUM || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] })
const viewport = { width: Number(process.env.OSOTA_PI_BROWSER_WIDTH || 1280), height: Number(process.env.OSOTA_PI_BROWSER_HEIGHT || 800) }
const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport })
const page = await context.newPage()
const errors = []
const sessions = []
const checks = []
let blockedLiveConnection = false
await page.route('**/api/pi/sessions/*/commands', async route => {
 const command = route.request().postDataJSON()
 if (command.op === 'connect' && command.provider !== 'mock') { blockedLiveConnection = true; await route.abort() }
 else await route.continue()
})
page.on('pageerror', e => errors.push(e.message))
page.on('dialog', dialog => void dialog.accept())
page.on('response', async response => {
 if (response.url() === `${origin}/api/pi/sessions` && response.status() === 201) sessions.push((await response.json()).id)
})
const wait = async (selector, text) => page.waitForFunction(({ selector, text }) => document.querySelector(selector)?.textContent?.includes(text), { selector, text })
const status = '.os-pi-status-text'
try {
 await page.goto(origin)
 await page.locator('#dock').getByRole('button', { name: 'Pi', exact: true }).click()
 const win = page.locator('.desktop-window[data-app="pi"]')
 await win.locator('.os-pi').waitFor()
 if (process.env.OSOTA_PI_BROWSER_EXPECT_UNAVAILABLE === '1') {
  await wait(status, 'configure OSOTA_PI_NATIVE_LIBRARY')
  assert.equal(await win.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true)
  await page.screenshot({ path: path.join(output, 'unavailable.png') })
  checks.push('Missing native core produces a setup message; Send disabled')
 } else {
  await wait(status, 'Ready')
  const input = win.getByRole('textbox', { name: 'Message Pi', exact: true })
  const send = win.getByRole('button', { name: 'Send', exact: true })
  const stop = win.getByRole('button', { name: 'Stop', exact: true })
  const snapshot = async name => page.screenshot({ path: path.join(output, `${name}.png`) })
  const submit = async text => { await input.fill(text); await send.click() }
  await snapshot('ready')
  assert.equal(await win.getByRole('combobox', { name: 'Pi model', exact: true }).inputValue(), 'mock')
  await win.getByRole('combobox', { name: 'Pi model', exact: true }).selectOption('mock-reasoner')
  await page.waitForFunction(() => document.querySelector('[aria-label="Thinking effort"]')?.value === 'medium')
  await win.getByRole('combobox', { name: 'Thinking effort', exact: true }).selectOption('high')
  await wait(status, 'Ready')
  await input.fill('Hello 世界 🦀 <script>not HTML</script>')
  await input.press('Control+Enter')
  await wait(status, 'Completed')
  assert.match(await win.locator('.os-pi-log').innerText(), /Native Pi 🦀: Hello 世界 🦀 <script>not HTML<\/script>/u)
  assert.equal(await win.locator('.os-pi-log script').count(), 0)
  checks.push('Native model/effort selection, keyboard submit, Unicode streaming and safe text rendering')
  await submit('/echo allow 世界 🦀')
  await win.getByRole('button', { name: 'Allow', exact: true }).waitFor()
  await snapshot('approval')
  assert.equal(await send.isDisabled(), true)
  await win.getByRole('button', { name: 'Allow', exact: true }).click()
  await wait(status, 'Completed')
  assert.match(await win.locator('.os-pi-log').innerText(), /Host tool result \(untrusted\): .*"status":"ok"/u)
  checks.push('Approval executes the real Go echo host tool through native continuation')
  await submit('/echo deny this')
  await win.getByRole('button', { name: 'Deny', exact: true }).click()
  await wait(status, 'Completed')
  assert.match(await win.locator('.os-pi-log').innerText(), /User declined\. Do not retry\./u)
  checks.push('Deny continues with the native denial result')
  await submit('/echo cancel this')
  await win.getByRole('button', { name: 'Allow', exact: true }).waitFor()
  await stop.click()
  await wait(status, 'Stopped')
  assert.equal(await win.getByRole('button', { name: 'Allow', exact: true }).count(), 0)
  await submit('after pending approval Stop')
  await wait(status, 'Completed')
  assert.match(await win.locator('.os-pi-log').innerText(), /Native Pi 🦀: after pending approval Stop/u)
  checks.push('Stop invalidates pending approval; fresh prompt succeeds')
  const assistantCount = await win.locator('.os-pi-message--assistant').count()
  await submit('streaming ' + 'chunk 🦀 '.repeat(150))
  await page.waitForFunction(count => document.querySelectorAll('.os-pi-message--assistant').length > count, assistantCount)
  await stop.click()
  await wait(status, 'Stopped')
  checks.push('Stop interrupts a streaming native response')
  await win.getByRole('button', { name: 'Connection…', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('openai')
  await dialog.getByRole('textbox', { name: 'API key or access token', exact: true }).fill('synthetic-not-a-token')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await win.getByRole('button', { name: 'Connection…', exact: true }).click()
  assert.equal(await dialog.getByRole('textbox', { name: 'API key or access token', exact: true }).inputValue(), '')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('synthetic-not-a-token')), false)
  await win.getByRole('button', { name: 'Connection…', exact: true }).click()
  await dialog.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('mock')
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await wait(status, 'Ready')
  checks.push('Connection sheet clears synthetic credentials on Cancel; offline reconnect works; no localStorage credentials or live provider calls')
  // Test real window geometry controls, not hand-written CSS overrides.
  await win.getByRole('button', { name: 'Resize Pi', exact: true }).focus()
  for (let i = 0; i < 24; i++) await page.keyboard.press('Shift+ArrowLeft')
  const bounds = await win.boundingBox()
  assert(bounds && bounds.width >= 360 && bounds.width <= 480, `narrow window width ${bounds?.width}`)
  const overflow = await win.evaluate(el => [...el.querySelectorAll('.os-pi-toolbar, .os-pi-input, .os-pi-log')].some(n => n.scrollWidth > n.clientWidth + 2))
  assert.equal(overflow, false, 'Pi controls overflow narrow window')
  const overlaps = await win.locator('.os-pi-message').evaluateAll(rows => rows.some((row, i) => row.scrollHeight > row.clientHeight + 1 || (i > 0 && rows[i - 1].getBoundingClientRect().bottom > row.getBoundingClientRect().top + 1)))
  assert.equal(overlaps, false, 'Long transcript rows overlap after resize')
  await snapshot('narrow')
  checks.push('360px window: composer, toolbar and transcript stay within bounds')
  const old = sessions.at(-1)
  await win.getByRole('button', { name: 'New Session', exact: true }).click()
  await wait(status, 'Ready')
  assert.equal(await win.locator('.os-pi-message').count(), 0)
  assert.equal(await page.evaluate(async id => (await fetch(`/api/pi/sessions/${id}/events`)).status, old), 404)
  checks.push('New Session closes old native process and discards transcript/connection')
  await submit('after reset')
  await wait(status, 'Completed')
  await snapshot('recovered')
  const closing = sessions.at(-1)
  await win.getByRole('button', { name: 'Close Pi', exact: true }).click()
  await win.waitFor({ state: 'detached' })
  await page.waitForFunction(async id => (await fetch(`/api/pi/sessions/${id}/events`)).status === 404, closing)
  checks.push('Window Close deletes the server session')
 }
 assert.deepEqual(errors, [], 'browser runtime errors')
 assert.equal(blockedLiveConnection, false, 'test attempted a live-provider connection')
 await writeFile(path.join(output, process.env.OSOTA_PI_BROWSER_EXPECT_UNAVAILABLE === '1' ? 'result-unavailable.json' : 'result.json'), JSON.stringify({ origin, viewport, checks, browserErrors: errors }, null, 2))
 console.log(JSON.stringify({ checks, browserErrors: errors }, null, 2))
} catch (error) {
 console.error(error)
 await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
 console.error(await page.locator('body').innerText().catch(() => 'Browser page unavailable'))
 throw error
} finally {
 for (const id of sessions) await page.request.delete(`${origin}/api/pi/sessions/${id}`, { headers: { Origin: origin } }).catch(() => {})
 await browser.close()
}

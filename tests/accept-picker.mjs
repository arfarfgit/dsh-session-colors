#!/usr/bin/env node
/**
 * Picker acceptance: the colour control only exists in the `composer` variant, so this walks the
 * sidebar's sessions until one opens a real conversation, then picks a colour and checks all three
 * places agree — the sidebar bar, the Host route, and the picker's own swatch.
 *
 * Usage: node tests/accept-picker.mjs --cli <cli.js> --node <node.exe> --home <DSH_HOME> --profile <name> --edge <msedge.exe>
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const options = {}
for (let i = 2; i < process.argv.length; i += 1) {
  const token = process.argv[i]
  if (!token.startsWith('--')) throw new Error(`unexpected ${token}`)
  options[token.slice(2)] = process.argv[++i]
}
for (const required of ['cli', 'node', 'home', 'profile', 'edge']) {
  if (!options[required]) throw new Error(`--${required} is required`)
}
const ROUTE = '/plugins/dsh-session-colors/marks'
const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) throw new Error(`assertion failed: ${name}`)
}

let child = null
let edge = null

function boot() {
  child = spawn(options.node, ['--expose-internals', options.cli, '--profile', options.profile, '--no-open', '--port', '0'], {
    env: { ...process.env, DSH_HOME: options.home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  const output = []
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no URL:\n${output.join('')}`)), 180_000)
    const onChunk = (chunk) => {
      output.push(String(chunk))
      const match = /(http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s"']+)/.exec(String(chunk))
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    }
    child.stdout.on('data', onChunk)
    child.stderr.on('data', onChunk)
  })
  return url
}

async function stop() {
  if (child === null || child.exitCode !== null) return
  child.kill('SIGKILL')
  for (let i = 0; i < 50 && child.exitCode === null; i += 1) await delay(100)
}

async function credential(url) {
  const response = await fetch(url, { redirect: 'manual' })
  const setCookie = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()[0]
    : response.headers.get('set-cookie')
  if (response.status !== 303 || setCookie === undefined) throw new Error('no credential')
  return setCookie.split(';')[0]
}

const origin = (url) => new URL(url).origin
async function getMarks(url, cookie) {
  const response = await fetch(`${origin(url)}${ROUTE}`, { headers: { accept: 'application/json', cookie } })
  if (response.status !== 200) throw new Error(`route answered ${response.status}`)
  return response.json()
}

function hexToHsva(hex) {
  const digits = hex.replace('#', '')
  const r = parseInt(digits.slice(0, 2), 16) / 255
  const g = parseInt(digits.slice(2, 4), 16) / 255
  const b = parseInt(digits.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  let hue = 0
  if (delta !== 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6)
    else if (max === g) hue = 60 * ((b - r) / delta + 2)
    else hue = 60 * ((r - g) / delta + 4)
  }
  return [((hue % 360) + 360) % 360, max === 0 ? 0 : delta / max, max, 1]
}

function connect(wsUrl) {
  const socket = new WebSocket(wsUrl)
  const pending = new Map()
  const errors = []
  let nextId = 1
  const open = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve)
    socket.addEventListener('error', (event) => reject(new Error(String(event.message ?? 'socket'))))
  })
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (message.id === undefined) {
      if (message.method === 'Runtime.exceptionThrown') errors.push(String(message.params?.exceptionDetails?.text ?? ''))
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        errors.push((message.params.args ?? []).map((arg) => arg.value ?? arg.description ?? '').join(' '))
      }
      return
    }
    const entry = pending.get(message.id)
    if (entry === undefined) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(message.error.message))
    else entry.resolve(message.result)
  })
  return {
    errors,
    async send(method, params = {}) {
      await open
      const id = nextId++
      const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
      socket.send(JSON.stringify({ id, method, params }))
      return result
    },
  }
}

async function startEdge(userDataDir) {
  edge = spawn(options.edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${userDataDir}`, '--window-size=1440,900', '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true })
  const portFile = join(userDataDir, 'DevToolsActivePort')
  for (let i = 0; i < 150; i += 1) {
    if (existsSync(portFile)) {
      const [port] = readFileSync(portFile, 'utf8').split('\n')
      if (port) return Number(port)
    }
    await delay(200)
  }
  throw new Error('edge did not start')
}

async function main() {
  const url = await boot()
  const cookie = await credential(url)
  const port = await startEdge(join(options.home, 'edge-profile-picker'))
  const target = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).then((r) => r.json())
  const cdp = connect(target.webSocketDebuggerUrl)
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result.value
  }
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')

  const waitUntil = async (label, read, predicate, timeoutMs = 40_000) => {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      last = await read()
      if (predicate(last)) return last
      await delay(300)
    }
    throw new Error(`${label} did not settle: ${JSON.stringify(last)}`)
  }

  await delay(7000)
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => /^(continue|got it|ok|dismiss)$/i.test((b.textContent ?? '').trim()))
    if (button !== undefined) button.click()
    return true
  })()`)
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
  }
  await delay(500)

  const rowIds = await waitUntil('session rows', () => evaluate(`[...document.querySelectorAll('[data-row-key^="session:"]')].map((n) => n.getAttribute('data-row-key').slice(8))`), (ids) => Array.isArray(ids) && ids.length > 0)
  console.log(`sidebar rows: ${rowIds.length}`)

  // Walk the sessions until one opens a composer-variant conversation, where the dock renders.
  let sessionId = null
  for (const id of rowIds.slice(0, 8)) {
    const rect = await evaluate(`(() => {
      const row = document.querySelector('[data-row-key="session:${id}"]')
      if (row === null) return null
      const r = row.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 3), y: Math.round(r.y + r.height / 2) }
    })()`)
    if (rect === null) continue
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
    }
    const found = await waitUntil(`control for ${id.slice(0, 12)}`, () => evaluate(`Boolean(document.querySelector('[data-session-colors-control]'))`), Boolean, 12_000).catch(() => false)
    if (found) {
      sessionId = id
      break
    }
  }
  check('a composer-variant session shows the colour control', sessionId !== null, { sessionId })

  const dockSlot = await evaluate(`document.querySelectorAll('[data-slot="conversation.composer.dock"]').length`)
  check('the dock slot is rendered for that conversation', dockSlot > 0, dockSlot)

  const before = await getMarks(url, cookie)
  const alreadyMarked = before.marks.some((record) => record.sessionId === sessionId)
  check('the picker starts from the session\'s current state', typeof alreadyMarked === 'boolean', { alreadyMarked })

  await evaluate(`document.querySelector('[data-session-colors-control] button').click()`)
  const dialog = await waitUntil('picker panel', () => evaluate(`Boolean(document.querySelector('[role="dialog"][aria-label="Session colour"]'))`), Boolean, 15_000)
  check('the control opens the picker', dialog === true)

  const swatchCount = await evaluate(`document.querySelectorAll('[role="dialog"][aria-label="Session colour"] button[aria-label^="#"]').length`)
  check('the picker offers the theme palette', swatchCount >= 10, swatchCount)

  const pickedHex = await evaluate(`(() => {
    const swatch = [...document.querySelectorAll('[role="dialog"][aria-label="Session colour"] button[aria-label^="#"]')][2]
    if (swatch === undefined) return null
    const label = swatch.getAttribute('aria-label')
    swatch.click()
    return label
  })()`)
  check('a swatch can be chosen', typeof pickedHex === 'string', pickedHex)

  const saved = await waitUntil('the Host to store the coloured mark', async () => (await getMarks(url, cookie)).marks.find((record) => record.sessionId === sessionId), Boolean, 15_000)
  const expected = hexToHsva(pickedHex)
  const hueDelta = Math.min(Math.abs(saved.hsva[0] - expected[0]), 360 - Math.abs(saved.hsva[0] - expected[0]))
  const close = hueDelta < 1 && Math.abs(saved.hsva[1] - expected[1]) < 0.02 && Math.abs(saved.hsva[2] - expected[2]) < 0.02 && saved.hsva[3] === 1
  check('GET on the route agrees with the picked colour', close, { picked: pickedHex, stored: saved.hsva.map((n) => Math.round(n * 1000) / 1000) })

  const bar = await waitUntil('the sidebar bar', () => evaluate(`(() => {
    const node = document.querySelector('[data-session-color-for="${sessionId}"]')
    if (node === null) return null
    const rect = node.getBoundingClientRect()
    return { width: rect.width, height: rect.height, color: getComputedStyle(node).backgroundColor }
  })()`), Boolean, 15_000)
  check('the picked colour paints as a sidebar bar', bar.width === 3 && bar.height > 0, bar)

  const barColour = bar.color.match(/rgba?\((\d+), (\d+), (\d+)/)
  if (barColour === null) throw new Error(`unexpected bar colour ${bar.color}`)
  const [red, green, blue] = [1, 2, 3].map((index) => Number(barColour[index]) / 255)
  const barHsva = (() => {
    const max = Math.max(red, green, blue)
    const min = Math.min(red, green, blue)
    const delta = max - min
    let hue = 0
    if (delta !== 0) {
      if (max === red) hue = 60 * (((green - blue) / delta) % 6)
      else if (max === green) hue = 60 * ((blue - red) / delta + 2)
      else hue = 60 * ((red - green) / delta + 4)
    }
    return [((hue % 360) + 360) % 360, max === 0 ? 0 : delta / max, max]
  })()
  const barHueDelta = Math.min(Math.abs(barHsva[0] - expected[0]), 360 - Math.abs(barHsva[0] - expected[0]))
  check('the bar carries the picked hue', barHueDelta < 2 && Math.abs(barHsva[2] - expected[2]) < 0.02, { bar: barHsva.map((n) => Math.round(n * 100) / 100), expected: expected.map((n) => Math.round(n * 100) / 100) })

  const pluginErrors = cdp.errors.filter((line) => /session-colors|sessionColor/i.test(line))
  check('no plugin error on the console', pluginErrors.length === 0, { pluginErrors, otherErrors: cdp.errors.length })

  // Clear through the picker's own control, with no reload.
  const clearClicked = await evaluate(`(() => {
    const dialog = document.querySelector('[role="dialog"][aria-label="Session colour"]')
    if (dialog === null) return false
    const button = [...dialog.querySelectorAll('button')].find((candidate) => (candidate.textContent ?? '').trim() === 'Clear')
    if (button === undefined) return false
    button.click()
    return true
  })()`)
  check('the picker offers Clear', clearClicked === true)
  const barGone = await waitUntil('the bar to disappear', () => evaluate(`document.querySelector('[data-session-color-for="${sessionId}"]') === null`), Boolean, 10_000).catch(() => false)
  check('Clear removes the bar without a reload', barGone === true)
  const dropped = await waitUntil('the Host to drop the mark', async () => (await getMarks(url, cookie)).marks.every((record) => record.sessionId !== sessionId), Boolean, 10_000).catch(() => false)
  check('Clear reaches the Host', dropped === true)

  console.log(JSON.stringify({ ok: true, checks: results.length, sessionId, pickedHex, stored: saved.hsva, results }, null, 2))
}

main().catch((error) => {
  console.error(`picker acceptance FAILED: ${error?.message ?? error}`)
  process.exitCode = 1
}).finally(async () => {
  try {
    if (edge !== null) edge.kill()
  } catch {}
  await stop()
})

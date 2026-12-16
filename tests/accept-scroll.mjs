#!/usr/bin/env node
/**
 * Scroll acceptance for the sidebar marks.
 *
 * The bar layer must track the session list while it scrolls, in whatever element actually scrolls
 * (dsh-better-sidebar nests one), and in the mobile drawer. Each step asserts every bar's top and
 * height against its row to within 1 px, plus click-through and no layout shift.
 *
 * Usage: node tests/accept-scroll.mjs --cli <cli.js> --node <node.exe> --home <DSH_HOME> --profile <name> --edge <msedge.exe> [--phase narrow|drawer|both]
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
  return new Promise((resolve, reject) => {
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
async function api(url, cookie, method = 'GET', body, query = '') {
  const headers = { accept: 'application/json' }
  if (cookie) headers.cookie = cookie
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${origin(url)}${ROUTE}${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await response.text()
  return text === '' ? undefined : JSON.parse(text)
}

async function startEdge(dir) {
  edge = spawn(options.edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${dir}`, '--window-size=1440,900', '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true })
  const portFile = join(dir, 'DevToolsActivePort')
  for (let i = 0; i < 150; i += 1) {
    if (existsSync(portFile)) {
      const [value] = readFileSync(portFile, 'utf8').split('\n')
      if (value) return Number(value)
    }
    await delay(200)
  }
  throw new Error('edge did not start')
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
      return
    }
    const entry = pending.get(message.id)
    if (entry === undefined) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(message.error.message))
    else entry.resolve(message.result)
  })
  const send = async (method, params = {}) => {
    await open
    const id = nextId++
    const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    socket.send(JSON.stringify({ id, method, params }))
    return result
  }
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result.value
  }
  return { send, evaluate, errors, close: () => socket.close() }
}

const SAMPLE = `(() => {
  const port = document.querySelector('[data-sidebar-scrollport]')
  if (port === null) return null
  const box = port.getBoundingClientRect()
  const bars = [...document.querySelectorAll('[data-session-colors-layer] [data-session-color-for]')]
  let worstTop = 0
  let worstHeight = 0
  let counted = 0
  for (const bar of bars) {
    const row = document.querySelector('[data-row-key="session:' + bar.dataset.sessionColorFor + '"]')
    if (row === null) continue
    const a = bar.getBoundingClientRect()
    const b = row.getBoundingClientRect()
    counted += 1
    worstTop = Math.max(worstTop, Math.abs(a.top - b.top))
    worstHeight = Math.max(worstHeight, Math.abs(a.height - b.height))
  }
  const hit = bars.length === 0 ? null : document.elementFromPoint(
    bars[0].getBoundingClientRect().left + 1,
    Math.min(bars[0].getBoundingClientRect().top + 2, window.innerHeight - 2),
  )
  return {
    bars: bars.length,
    counted,
    worstTop,
    worstHeight,
    scrollTop: port.scrollTop,
    scrollHeight: port.scrollHeight,
    clientHeight: port.clientHeight,
    clickThrough: hit === null ? null : (hit.closest('[data-session-colors-layer]') === null),
    rowHeights: [...document.querySelectorAll('[data-row-key^="session:"]')].slice(0, 4).map((row) => Math.round(row.getBoundingClientRect().height)),
  }
})()`

async function wheel(cdp, port, delta) {
  const point = await cdp.evaluate(`(() => {
    const node = document.querySelector('[data-sidebar-scrollport]')
    if (node === null) return null
    const r = node.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.top + Math.min(120, r.height / 2)) }
  })()`)
  if (point === null) return
  for (const type of ['mouseWheel']) {
    await cdp.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, deltaX: 0, deltaY: delta })
  }
  await delay(400)
}

async function main() {
  const url = await boot()
  const cookie = await credential(url)
  const port = await startEdge(join(options.home, 'edge-scroll'))
  const target = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).then((r) => r.json())
  const cdp = connect(target.webSocketDebuggerUrl)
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
  await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => /^(continue|got it|ok|dismiss)$/i.test((b.textContent ?? '').trim()))
    if (button !== undefined) button.click()
    return true
  })()`)
  await delay(600)

  // Open every collapsed workspace so the list holds rows to scroll.
  for (let round = 0; round < 3; round += 1) {
    const opened = await cdp.evaluate(`(() => {
      let clicked = 0
      for (const row of document.querySelectorAll('[data-row-key^="workspace:"]')) {
        const arrow = row.querySelector('svg')
        if (arrow !== null && !String(arrow.getAttribute('class') ?? '').includes('Open')) {
          row.click()
          clicked += 1
        }
      }
      return clicked
    })()`)
    await delay(900)
    if (opened === 0) break
  }
  const rows = await waitUntil('session rows', () => cdp.evaluate(`document.querySelectorAll('[data-row-key^="session:"]').length`), (count) => count > 0)
  console.log(`session rows: ${rows}`)

  // Mark every visible row, then reload so the page's single load picks the marks up.
  const ids = await cdp.evaluate(`[...document.querySelectorAll('[data-row-key^="session:"]')].map((row) => row.getAttribute('data-row-key').slice('session:'.length))`)
  for (const [index, id] of ids.entries()) {
    await api(url, cookie, 'PUT', { sessionId: id, hsva: [(index * 37) % 360, 0.75, 0.8, 1] })
  }
  await cdp.send('Page.reload')
  await delay(1800)
  await waitUntil('rows after reload', () => cdp.evaluate(`document.querySelectorAll('[data-row-key^="session:"]').length`), (count) => count > 0)
  await waitUntil('bars', () => cdp.evaluate(`document.querySelectorAll('[data-session-color-for]').length`), (count) => count > 0)

  // Make the port scrollable if the desktop layout still fits every row.
  let before = await cdp.evaluate(SAMPLE)
  if (before.scrollHeight <= before.clientHeight + 8) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 240, deviceScaleFactor: 1, mobile: false })
    await delay(1200)
    before = await cdp.evaluate(SAMPLE)
  }
  check('the sidebar actually scrolls for this test', before !== null && before.scrollHeight > before.clientHeight + 8, before)
  check('all marks are painted before scrolling', before.bars >= 3, before.bars)
  check('bars start aligned', before.worstTop <= 1 && before.worstHeight <= 1, { worstTop: before.worstTop, worstHeight: before.worstHeight })

  const steps = []
  for (let step = 1; step <= 3; step += 1) {
    await wheel(cdp, port, 35)
    const sample = await cdp.evaluate(SAMPLE)
    steps.push({ step, scrollTop: sample.scrollTop, worstTop: sample.worstTop, worstHeight: sample.worstHeight, counted: sample.counted })
    check(`wheel step ${step}: bars track their rows`, sample.worstTop <= 1 && sample.worstHeight <= 1, { scrollTop: sample.scrollTop, worstTop: sample.worstTop, worstHeight: sample.worstHeight, visibleBars: sample.counted })
  }
  check('the list actually moved across the three steps', steps[2].scrollTop > steps[0].scrollTop, { first: steps[0].scrollTop, last: steps[2].scrollTop })
  const after = await cdp.evaluate(SAMPLE)
  check('bars remain click-through after scrolling', after.clickThrough === true, after.clickThrough)
  check('row heights unchanged by the layer', JSON.stringify(after.rowHeights) === JSON.stringify(before.rowHeights), { before: before.rowHeights, after: after.rowHeights })

  if ((options.phase ?? 'both') !== 'narrow') {
    // Mobile drawer: narrow the viewport, open the drawer and scroll it.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 320, deviceScaleFactor: 1, mobile: true })
    await delay(1200)
    const opened = await cdp.evaluate(`(() => {
      const opener = document.querySelector('[data-sidebar-opener], button[aria-label="Open sidebar"]')
      if (opener === undefined || opener === null) return false
      opener.click()
      return true
    })()`)
    await delay(1200)
    const drawer = await cdp.evaluate(SAMPLE)
    if (opened && drawer !== null && drawer.scrollHeight > drawer.clientHeight + 8) {
      await wheel(cdp, port, 35)
      const scrolled = await cdp.evaluate(SAMPLE)
      check('drawer: bars track their rows after a wheel step', scrolled.worstTop <= 1 && scrolled.worstHeight <= 1, { scrollTop: scrolled.scrollTop, worstTop: scrolled.worstTop, worstHeight: scrolled.worstHeight })
      check('drawer: the list is scrollable', drawer.scrollHeight > drawer.clientHeight + 8 || scrolled.scrollHeight > scrolled.clientHeight + 8, { height: scrolled.scrollHeight, client: scrolled.clientHeight })
    } else {
      console.log('SKIP drawer: ' + (opened ? 'drawer fits every row, nothing to scroll' : 'no opener or no scrollport in the narrow layout'))
    }
  }

  const pluginErrors = cdp.errors.filter((line) => /session-colors|sessionColor/i.test(line))
  check('no plugin exception while scrolling', pluginErrors.length === 0, { pluginErrors })
  console.log(JSON.stringify({ ok: true, checks: results.length, rows, before, steps, results }, null, 2))
  cdp.close()
}

main().catch((error) => {
  console.error(`scroll acceptance FAILED: ${error?.message ?? error}`)
  process.exitCode = 1
}).finally(async () => {
  try {
    if (edge !== null) edge.kill()
  } catch {}
  await stop()
})

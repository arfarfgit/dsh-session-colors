#!/usr/bin/env node
/**
 * Disable check (acceptance 4): the same page with and without the bundle installed.
 * Phase A measures the live layout, phase B removes the bundle from the profile package.json,
 * restarts, and measures the stock layout. Prints one JSON object; restores the profile.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const options = {}
for (let i = 2; i < process.argv.length; i += 1) {
  const token = process.argv[i]
  if (!token.startsWith('--')) throw new Error(`unexpected ${token}`)
  options[token.slice(2)] = process.argv[++i]
}
const PROFILE_DIR = join(options.home, 'profiles', options.profile)
const PACKAGE = join(PROFILE_DIR, 'package.json')
const BUNDLE = '@npmghost/dsh-session-colors'
const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) throw new Error(`assertion failed: ${name}`)
}

let child = null
let edge = null
let port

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

async function measure(url) {
  const target = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).then((r) => r.json())
  const socket = new WebSocket(target.webSocketDebuggerUrl)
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
  await send('Runtime.enable')
  await send('Page.enable')
  await delay(7000)
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => /^(continue|got it|ok|dismiss)$/i.test((b.textContent ?? '').trim()))
    if (button !== undefined) button.click()
    return true
  })()`)
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
  }
  await delay(1200)
  const state = await evaluate(`(() => {
    const port = document.querySelector('[data-sidebar-scrollport]')
    const rows = [...document.querySelectorAll('[data-row-key^="session:"]')].map((row) => Math.round(row.getBoundingClientRect().height))
    return {
      layer: document.querySelectorAll('[data-session-colors-layer]').length,
      bars: document.querySelectorAll('[data-session-color-for]').length,
      rows: rows.length,
      rowHeights: rows.slice(0, 6),
      scrollHeight: port === null ? 0 : port.scrollHeight,
    }
  })()`)
  socket.close()
  return { state, errors }
}

async function main() {
  const original = readFileSync(PACKAGE, 'utf8')
  port = await startEdge(join(options.home, 'edge-profile-disable'))
  try {
    const withUrl = await boot()
    const withPlugin = await measure(withUrl)
    await stop()
    check('enabled: the plugin paints its layer', withPlugin.state.layer > 0 && withPlugin.state.bars > 0, withPlugin.state)
    check('enabled: rows are present', withPlugin.state.rows > 0, withPlugin.state.rows)

    const without = JSON.parse(original)
    without.dsh.profile.bundles = without.dsh.profile.bundles.filter((name) => name !== BUNDLE)
    writeFileSync(PACKAGE, `${JSON.stringify(without, null, 2)}\n`)

    const offUrl = await boot()
    const disabled = await measure(offUrl)
    await stop()
    check('disabled: no layer and no bars', disabled.state.layer === 0 && disabled.state.bars === 0, disabled.state)
    check('disabled: no uncaught exception', disabled.errors.length === 0, disabled.errors)
    check('disabled: same rows and row heights', JSON.stringify(disabled.state.rowHeights) === JSON.stringify(withPlugin.state.rowHeights) && disabled.state.rows === withPlugin.state.rows, { before: withPlugin.state.rowHeights, after: disabled.state.rowHeights })
    check('disabled: same scroll height', Math.abs(disabled.state.scrollHeight - withPlugin.state.scrollHeight) <= 2, { before: withPlugin.state.scrollHeight, after: disabled.state.scrollHeight })
    console.log(JSON.stringify({ ok: true, checks: results.length, enabled: withPlugin.state, disabled: disabled.state, results }, null, 2))
  } finally {
    writeFileSync(PACKAGE, original)
    if (edge !== null) edge.kill()
    await stop()
  }
}

main().catch((error) => {
  console.error(`disable check FAILED: ${error?.message ?? error}`)
  process.exitCode = 1
})

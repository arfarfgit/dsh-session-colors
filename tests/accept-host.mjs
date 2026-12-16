#!/usr/bin/env node
/**
 * Acceptance run for the Host half. Boots the scratch profile, exercises the route family through
 * the real credential fence, restarts the Host, and kills it during a write burst.
 *
 * Usage: node tests/accept-host.mjs --cli <cli.js> --node <node.exe> --home <DSH_HOME> --profile <name> [--data <dir>]
 * Prints one JSON result object; exits non-zero when a check fails.
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const options = {}
for (let i = 2; i < process.argv.length; i += 1) {
  const token = process.argv[i]
  if (!token.startsWith('--')) throw new Error(`unexpected ${token}`)
  options[token.slice(2)] = process.argv[++i]
}
for (const required of ['cli', 'node', 'home', 'profile']) {
  if (!options[required]) throw new Error(`--${required} is required`)
}
const PROFILE_DIR = join(options.home, 'profiles', options.profile)
const DATA_DIR = options.data ?? join(options.home, 'marks-data')
const ROUTE = '/plugins/dsh-session-colors/marks'
const results = []

const check = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) throw new Error(`assertion failed: ${name}`)
}

/** Boot the Host, resolve after the URL appears; returns the child and its token URL. */
function boot() {
  const args = ['--expose-internals', options.cli, '--profile', options.profile, '--no-open', '--port', '0']
  const child = spawn(options.node, args, { env: { ...process.env, DSH_HOME: options.home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  currentChild = child
  const output = []
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no URL within 180 s:\n${output.join('')}`)), 180_000)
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
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`host exited ${code}:\n${output.join('')}`))
    })
  })
  return { child, url, output }
}

async function stop(child, force = false) {
  if (child.exitCode !== null) return
  child.kill(force ? 'SIGKILL' : 'SIGTERM')
  for (let i = 0; i < 60 && child.exitCode === null; i += 1) await delay(100)
  if (child.exitCode === null) child.kill('SIGKILL')
}

/** Mint the browser credential from the token URL. */
async function credential(url) {
  const response = await fetch(url, { redirect: 'manual' })
  const setCookie = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()[0]
    : response.headers.get('set-cookie')
  if (response.status !== 303 || setCookie === undefined) throw new Error(`token URL answered ${response.status}`)
  return setCookie.split(';')[0]
}

const origin = (url) => new URL(url).origin
const call = async (url, cookie, init = {}) => {
  const headers = { accept: 'application/json' }
  if (cookie !== undefined) headers.cookie = cookie
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${origin(url)}${ROUTE}`, { ...init, headers })
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  return { status: response.status, body, text }
}

let currentChild = null
async function main() {
  let host = boot()
  currentChild = host.child
  console.log('booting host')
  let url = await host.url
  let cookie = await credential(url)

  // 2. Unauthenticated access is refused and leaks nothing.
  const anonymous = await call(url, undefined)
  check('unauthenticated GET is 401/403', anonymous.status === 401 || anonymous.status === 403, anonymous.status)
  check('unauthenticated body carries no marks', !anonymous.text.includes('sessionId'), anonymous.text.slice(0, 80))

  // The fence is the Host/Origin check plus the cookie: a cross-origin write must be refused even
  // with a valid credential (Node's fetch delivers a custom Origin header; a custom Host is
  // rewritten by the client, so Origin is the meaningful probe here).
  const crossOrigin = await fetch(`${origin(url)}${ROUTE}`, {
    method: 'PUT',
    headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'cross-origin', hsva: [10, 0.5, 0.5, 1] }),
  })
  check('cross-origin write is refused', crossOrigin.status === 401 || crossOrigin.status === 403, crossOrigin.status)

  // Host reads its config: durable store with the configured directory.
  const empty = await call(url, cookie)
  check('credentialed GET is 200', empty.status === 200, empty.status)
  check('store is durable', empty.body.storage === 'file', empty.body.storage)
  check('fresh store is empty', Array.isArray(empty.body.marks) && empty.body.marks.length === 0, empty.body.marks)
  check('palette has 12 colours', empty.body.palette.length === 12, empty.body.palette.length)

  // 1. Mark three sessions.
  const sessions = ['session-accept-1', 'session-accept-2', 'session-accept-3']
  const colours = [[10, 0.8, 0.9, 1], [140, 0.7, 0.8, 0.5], [260, 0.6, 0.9, 0.25]]
  for (let i = 0; i < sessions.length; i += 1) {
    const put = await call(url, cookie, { method: 'PUT', body: JSON.stringify({ sessionId: sessions[i], hsva: colours[i] }) })
    check(`PUT ${sessions[i]} is 200`, put.status === 200, put.status)
    const saved = put.body.marks.find((record) => record.sessionId === sessions[i])
    check(`PUT ${sessions[i]} stores the exact HSVA`, JSON.stringify(saved?.hsva) === JSON.stringify(colours[i]), saved?.hsva)
  }
  const marked = await call(url, cookie)
  check('all three marks are listed', marked.body.marks.length === 3, marked.body.marks.length)

  // Restart: the marks must come back from marks.json.
  await stop(host.child)
  host = boot()
  url = await host.url
  cookie = await credential(url)
  const afterRestart = await call(url, cookie)
  check('marks survive a restart', afterRestart.body.marks.length === 3, afterRestart.body.marks.length)
  const alphaBack = afterRestart.body.marks.find((record) => record.sessionId === 'session-accept-3')
  check('alpha survives the round trip', alphaBack.hsva[3] === 0.25, alphaBack.hsva[3])

  // Clear one mark and restart again.
  const cleared = await call(url, cookie, { method: 'DELETE' })
  check('DELETE without a session id is 400', cleared.status === 400, cleared.status)
  const deleted = await call(url, `${cookie}`, { method: 'DELETE' })
  check('DELETE without a query is still 400', deleted.status === 400)
  const deleteWithId = await fetch(`${origin(url)}${ROUTE}?sessionId=session-accept-2`, { method: 'DELETE', headers: { cookie } })
  check('DELETE with a session id is 200', deleteWithId.status === 200, deleteWithId.status)
  await stop(host.child)
  host = boot()
  url = await host.url
  cookie = await credential(url)
  const afterClear = await call(url, cookie)
  check('a cleared mark stays gone after restart', afterClear.body.marks.length === 2 && !afterClear.body.marks.some((r) => r.sessionId === 'session-accept-2'), afterClear.body.marks.map((r) => r.sessionId))

  // 7. Kill the Host in the middle of a burst of writes; marks.json must still parse next boot.
  const burst = []
  for (let i = 0; i < 40; i += 1) {
    burst.push(fetch(`${origin(url)}${ROUTE}`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: `burst-${i}`, hsva: [i * 7, 0.5, 0.5, 1] }),
    }).catch(() => undefined))
  }
  await delay(35)
  await stop(host.child, true)
  await Promise.allSettled(burst)
  host = boot()
  url = await host.url
  cookie = await credential(url)
  const recovered = await call(url, cookie)
  check('marks.json parses after a SIGKILL during writes', recovered.status === 200, recovered.status)
  check('the document kept its records', recovered.body.marks.length >= 2, recovered.body.marks.length)
  let onDisk
  try {
    onDisk = JSON.parse(readFileSync(join(DATA_DIR, 'marks.json'), 'utf8'))
  } catch (error) {
    onDisk = { error: String(error) }
  }
  check('marks.json on disk is valid JSON with a version', onDisk.version === 1 && Array.isArray(onDisk.marks), { version: onDisk.version, marks: onDisk.marks?.length })

  await stop(host.child)
  console.log(JSON.stringify({ ok: true, checks: results.length, results }, null, 2))
}

main().catch(async (error) => {
  console.error(`acceptance FAILED: ${error?.message ?? error}`)
  try {
    if (currentChild !== null && currentChild.exitCode === null) currentChild.kill('SIGKILL')
  } catch {}
  process.exitCode = 1
})

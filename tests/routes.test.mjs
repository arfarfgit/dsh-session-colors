import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { apply, createMarksHandler, fenceOf, resolvePalette, DEFAULT_PALETTE } from '../src/index.js'
import { createMarksStore } from '../src/marks.js'

let dir

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'session-colors-routes-'))
})

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

const settings = { palette: [...DEFAULT_PALETTE], chipStyle: 'bar' }
const allow = () => undefined

/** A Node-ish request with a JSON body. */
function request(options = {}) {
  const body = options.body === undefined ? '' : JSON.stringify(options.body)
  const chunks = body === '' ? [] : [Buffer.from(body, 'utf8')]
  return {
    method: options.method ?? 'GET',
    url: options.url ?? '/plugins/dsh-session-colors/marks',
    headers: {
      host: '127.0.0.1:3000',
      ...(options.body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
      ...(options.headers ?? {}),
    },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

/** A response recorder. */
function response() {
  const captured = { status: 0, headers: {}, body: '' }
  const res = {
    statusCode: 0,
    setHeader(name, value) {
      captured.headers[name.toLowerCase()] = String(value)
    },
    end(body) {
      captured.status = this.statusCode
      captured.body = body === undefined ? '' : String(body)
    },
  }
  return { res, captured }
}

async function call(handler, req) {
  const { res, captured } = response()
  await handler(req, res)
  return captured
}

describe('route registration', () => {
  it('adds connection.authentication to the route-owning inject only when the host provides it', () => {
    for (const modern of [false, true]) {
      const injectCalls = []
      const routes = []
      const effects = []
      const ctx = {
        logger: { info() {}, warn() {} },
        inject(dependencies, callback) {
          injectCalls.push([...dependencies])
          callback(ctx)
        },
        get(name) {
          return modern && name === 'connection.authentication' ? { authenticate() { return { peer: {} } } } : undefined
        },
        effect(effect, label) {
          effects.push(label)
          return effect()
        },
        webServer: {
          register(route) {
            routes.push(route)
            return () => {}
          },
        },
        connection: { requestRejection: () => undefined },
      }
      apply(ctx, {})
      const expected = modern
        ? [['webServer', 'connection'], ['webServer', 'connection', 'connection.authentication']]
        : [['webServer', 'connection']]
      assert.deepEqual(injectCalls, expected)
      assert.equal(routes.length, 1)
      assert.equal(routes[0].path, '/plugins/dsh-session-colors/marks')
      assert.equal(routes[0].auth, 'required')
      assert.equal(effects.length, 1)
    }
  })
})

describe('credential fence', () => {
  it('refuses with the status the connection service returns and never touches the store', async () => {
    for (const status of [401, 403]) {
      const fetcher = () => {
        throw new Error('the store must not be reached')
      }
      const store = createMarksStore({})
      const handler = createMarksHandler(store, settings, () => status)
      const captured = await call(handler, request())
      assert.equal(captured.status, status)
    }
  })

  it('is applied before the method check, so an unauthenticated PATCH is 401', async () => {
    const handler = createMarksHandler(createMarksStore({}), settings, () => 401)
    assert.equal((await call(handler, request({ method: 'PATCH' }))).status, 401)
  })

  it('closes when the connection service cannot answer', () => {
    assert.equal(fenceOf(undefined)(request()), 403)
    assert.equal(fenceOf({})(request()), 403)
    assert.equal(fenceOf({ requestRejection: () => { throw new Error('boom') } })(request()), 403)
    assert.equal(fenceOf({ requestRejection: () => undefined })(request()), undefined)
    assert.equal(fenceOf({ requestRejection: () => 401 })(request()), 401)
  })

  it('falls back to admit() on a host without requestRejection (0.3.x)', () => {
    assert.equal(fenceOf({ admit: () => ({ peer: {} }) })(request()), undefined)
    assert.equal(fenceOf({ admit: () => ({ rejection: 401 }) })(request()), 401)
    assert.equal(fenceOf({ admit: () => ({ rejection: 403 }) })(request()), 403)
    assert.equal(fenceOf({ admit: () => ({ rejection: 503 }) })(request()), 503)
    assert.equal(fenceOf({ admit: () => { throw new Error('no inject') } })(request()), 403)
    // A requestRejection method, when present, stays the first choice.
    assert.equal(fenceOf({ requestRejection: () => 403, admit: () => ({ peer: {} }) })(request()), 403)
  })
})

describe('GET /marks', () => {
  it('returns the marks, palette, chip style and storage', async () => {
    const store = createMarksStore({ dataDir: dir })
    store.set('a', [120, 0.5, 0.5, 1])
    const handler = createMarksHandler(store, settings, allow)
    const captured = await call(handler, request())
    assert.equal(captured.status, 200)
    assert.equal(captured.headers['cache-control'], 'no-store')
    const body = JSON.parse(captured.body)
    assert.equal(body.storage, 'file')
    assert.equal(body.chipStyle, 'bar')
    assert.deepEqual(body.palette, [...DEFAULT_PALETTE])
    assert.equal(body.marks.length, 1)
    assert.equal(body.marks[0].sessionId, 'a')
  })

  it('reports memory-only storage without a data directory', async () => {
    const handler = createMarksHandler(createMarksStore({}), settings, allow)
    const body = JSON.parse((await call(handler, request())).body)
    assert.equal(body.storage, 'memory')
  })
})

describe('PUT and POST /marks', () => {
  it('sets a mark and returns the new view', async () => {
    const store = createMarksStore({ dataDir: dir })
    const handler = createMarksHandler(store, settings, allow)
    const captured = await call(handler, request({ method: 'PUT', body: { sessionId: 's1', hsva: [200, 0.6, 0.7, 0.5] } }))
    assert.equal(captured.status, 200)
    const body = JSON.parse(captured.body)
    const saved = body.marks.find((record) => record.sessionId === 's1')
    assert.ok(saved, 'the mark is in the view')
    assert.deepEqual(saved.hsva, [200, 0.6, 0.7, 0.5])
    const persisted = JSON.parse(readFileSync(join(dir, 'marks.json'), 'utf8'))
    assert.deepEqual(persisted.marks.find((record) => record.sessionId === 's1').hsva, [200, 0.6, 0.7, 0.5])
  })

  it('accepts POST as well', async () => {
    const handler = createMarksHandler(createMarksStore({}), settings, allow)
    const captured = await call(handler, request({ method: 'POST', body: { sessionId: 's2', hsva: [10, 0.1, 0.9, 1] } }))
    assert.equal(captured.status, 200)
    assert.ok(JSON.parse(captured.body).marks.some((record) => record.sessionId === 's2'))
  })

  it('rejects a missing session id and an out-of-range colour', async () => {
    const handler = createMarksHandler(createMarksStore({}), settings, allow)
    assert.equal((await call(handler, request({ method: 'PUT', body: { hsva: [10, 0.1, 0.9, 1] } }))).status, 400)
    assert.equal((await call(handler, request({ method: 'PUT', body: { sessionId: 's', hsva: [10, 2, 0.9, 1] } }))).status, 400)
  })

  it('rejects a body that is not JSON or is labelled something else', async () => {
    const handler = createMarksHandler(createMarksStore({}), settings, allow)
    const wrongType = await call(handler, request({ method: 'PUT', body: { sessionId: 's', hsva: [0, 0, 0, 1] }, headers: { 'content-type': 'text/plain' } }))
    assert.equal(wrongType.status, 415)
  })
})

describe('DELETE /marks', () => {
  it('clears one mark named in the query string', async () => {
    const store = createMarksStore({})
    store.set('gone', [0, 0.5, 0.5, 1])
    const handler = createMarksHandler(store, settings, allow)
    const captured = await call(handler, request({ method: 'DELETE', url: '/plugins/dsh-session-colors/marks?sessionId=gone' }))
    assert.equal(captured.status, 200)
    assert.deepEqual(JSON.parse(captured.body).marks, [])
  })

  it('requires a session id', async () => {
    const handler = createMarksHandler(createMarksStore({}), settings, allow)
    assert.equal((await call(handler, request({ method: 'DELETE' }))).status, 400)
  })
})

describe('everything else', () => {
  it('answers 405 with an Allow header', async () => {
    const handler = createMarksHandler(createMarksStore({}), settings, allow)
    const captured = await call(handler, request({ method: 'PATCH' }))
    assert.equal(captured.status, 405)
    assert.equal(captured.headers.allow, 'GET, POST, PUT, DELETE')
  })
})

describe('palette resolution', () => {
  it('keeps valid hex entries and falls back for junk', () => {
    assert.deepEqual(resolvePalette(['#112233', 'nope', 'red', '#445566']), ['#112233', '#445566'])
    assert.deepEqual(resolvePalette(undefined), [...DEFAULT_PALETTE])
    assert.deepEqual(resolvePalette([]), [...DEFAULT_PALETTE])
    assert.equal(DEFAULT_PALETTE.length, 12)
  })
})

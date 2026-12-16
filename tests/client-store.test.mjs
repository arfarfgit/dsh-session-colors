import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { loadClientPlugin, sleep } from './_client-loader.mjs'

let createStore
let ROUTE

before(async () => {
  const { plugin } = await loadClientPlugin()
  createStore = plugin.__internals.createStore
  ROUTE = plugin.__internals.ROUTE
})

const body = (marks) => ({
  marks: marks.map(([sessionId, hsva]) => ({ sessionId, hsva, updatedAt: '2026-01-01T00:00:00.000Z' })),
  palette: ['#112233', '#445566'],
  chipStyle: 'dot',
  storage: 'file',
})

/** A fetch stand-in that records every call and answers from `answer`. */
function makeFetcher(answer) {
  const calls = []
  const fetcher = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body) })
    return { ok: true, status: 200, json: async () => answer(url, init) }
  }
  return { fetcher, calls }
}

describe('client store', () => {
  it('loads marks, palette and chip style from the route', async () => {
    const { fetcher, calls } = makeFetcher(() => body([['s1', [10, 0.5, 0.5, 1]]]))
    const store = createStore({ fetcher })
    store.start()
    await sleep(20)
    const snapshot = store.getSnapshot()
    assert.equal(calls[0].url, ROUTE)
    assert.equal(snapshot.status, 'ready')
    assert.deepEqual(snapshot.marks.s1.hsva, [10, 0.5, 0.5, 1])
    assert.deepEqual(snapshot.palette, ['#112233', '#445566'])
    assert.equal(snapshot.chipStyle, 'dot')
    store.stop()
  })

  it('updates optimistically and sends one coalesced PUT', async () => {
    const { fetcher, calls } = makeFetcher(() => body([['s1', [20, 0.4, 0.6, 1]]]))
    const store = createStore({ fetcher })
    store.start()
    await sleep(20)
    store.set('s1', [10, 0.5, 0.5, 1])
    store.set('s1', [15, 0.5, 0.5, 1])
    store.set('s1', [20, 0.4, 0.6, 1])
    assert.deepEqual(store.getSnapshot().marks.s1.hsva, [20, 0.4, 0.6, 1], 'the local view updates at once')
    await sleep(320)
    const writes = calls.filter((call) => call.method === 'PUT')
    assert.equal(writes.length, 1, 'three changes inside the window become one write')
    assert.deepEqual(writes[0].body, { sessionId: 's1', hsva: [20, 0.4, 0.6, 1] })
    store.stop()
  })

  it('clears optimistically and sends a DELETE with the id in the query', async () => {
    const { fetcher, calls } = makeFetcher(() => body([]))
    const store = createStore({ fetcher })
    store.start()
    await sleep(20)
    store.set('s1', [10, 0.5, 0.5, 1])
    store.clear('s1')
    assert.equal(store.getSnapshot().marks.s1, undefined)
    await sleep(320)
    const deletes = calls.filter((call) => call.method === 'DELETE')
    assert.equal(deletes.length, 1)
    assert.equal(deletes[0].url, `${ROUTE}?sessionId=s1`)
    assert.equal(deletes[0].body, undefined)
    store.stop()
  })

  it('reports an unreachable route in one field and keeps working locally', async () => {
    const fetcher = async () => {
      throw new Error('connect ECONNREFUSED')
    }
    const store = createStore({ fetcher })
    store.start()
    await sleep(20)
    const snapshot = store.getSnapshot()
    assert.equal(snapshot.status, 'unreachable')
    assert.match(snapshot.error, /ECONNREFUSED/)
    // The UI still gets a usable local store.
    store.set('local', [30, 0.3, 0.3, 1])
    assert.deepEqual(store.getSnapshot().marks.local.hsva, [30, 0.3, 0.3, 1])
    store.stop()
  })

  it('rejects a non-2xx answer as unreachable', async () => {
    const fetcher = async () => ({ ok: false, status: 401, json: async () => ({}) })
    const store = createStore({ fetcher })
    store.start()
    await sleep(20)
    assert.equal(store.getSnapshot().status, 'unreachable')
    assert.match(store.getSnapshot().error, /401/)
    store.stop()
  })

  it('sanitises a hostile payload', async () => {
    const fetcher = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        marks: [
          { sessionId: 'ok', hsva: [10, 0.2, 0.3, 1] },
          { sessionId: 'bad', hsva: [10, 2, 0.3, 1] },
          { sessionId: 5, hsva: [10, 0.2, 0.3, 1] },
          null,
        ],
        palette: ['#112233', 'not-a-colour'],
        chipStyle: 'triangle',
      }),
    })
    const store = createStore({ fetcher })
    store.start()
    await sleep(20)
    const snapshot = store.getSnapshot()
    assert.deepEqual(Object.keys(snapshot.marks), ['ok'])
    assert.deepEqual(snapshot.palette, ['#112233'])
    assert.equal(snapshot.chipStyle, 'bar')
    store.stop()
  })

  it('falls back to the default palette when the route offers none', async () => {
    const fetcher = async () => ({ ok: true, status: 200, json: async () => ({ marks: [] }) })
    const store = createStore({ fetcher })
    store.start()
    await sleep(20)
    assert.equal(store.getSnapshot().palette.length, 12)
    store.stop()
  })
})

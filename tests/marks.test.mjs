import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import {
  MARKS_FILE,
  createMarksStore,
  normalizeHsva,
  normalizeRecord,
  parseMarksDocument,
  serializeMarksDocument,
} from '../src/marks.js'

let dir

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'session-colors-marks-'))
})

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

const at = (iso) => () => iso

describe('normalizeHsva', () => {
  it('accepts four in-range numbers', () => {
    assert.deepEqual(normalizeHsva([10, 0.5, 0.75, 1]), [10, 0.5, 0.75, 1])
  })

  it('rejects wrong arity, non-numbers and out-of-range values', () => {
    assert.equal(normalizeHsva([1, 2, 3]), undefined)
    assert.equal(normalizeHsva([1, 2, 3, 4, 5]), undefined)
    assert.equal(normalizeHsva(['1', 0.2, 0.3, 1]), undefined)
    assert.equal(normalizeHsva([1, 0.2, 0.3, Number.NaN]), undefined)
    assert.equal(normalizeHsva([361, 0.2, 0.3, 1]), undefined)
    assert.equal(normalizeHsva([1, 1.2, 0.3, 1]), undefined)
    assert.equal(normalizeHsva([1, 0.2, -0.1, 1]), undefined)
    assert.equal(normalizeHsva([1, 0.2, 0.3, 2]), undefined)
  })
})

describe('normalizeRecord', () => {
  it('accepts a complete record', () => {
    const record = { sessionId: 'abc', hsva: [10, 0.5, 0.5, 1], updatedAt: '2026-01-01T00:00:00.000Z' }
    assert.deepEqual(normalizeRecord(record), record)
  })

  it('drops records with a missing or malformed field', () => {
    assert.equal(normalizeRecord(null), undefined)
    assert.equal(normalizeRecord('x'), undefined)
    assert.equal(normalizeRecord({ hsva: [0, 0, 0, 1], updatedAt: '2026-01-01T00:00:00.000Z' }), undefined)
    assert.equal(normalizeRecord({ sessionId: '', hsva: [0, 0, 0, 1], updatedAt: '2026-01-01T00:00:00.000Z' }), undefined)
    assert.equal(normalizeRecord({ sessionId: 'a', hsva: [0, 0, 0], updatedAt: '2026-01-01T00:00:00.000Z' }), undefined)
    assert.equal(normalizeRecord({ sessionId: 'a', hsva: [0, 0, 0, 1] }), undefined)
    assert.equal(normalizeRecord({ sessionId: 'a', hsva: [0, 0, 0, 1], updatedAt: 'not-a-date' }), undefined)
  })
})

describe('parseMarksDocument', () => {
  it('returns nothing for junk', () => {
    assert.deepEqual(parseMarksDocument('not json'), [])
    assert.deepEqual(parseMarksDocument('[]'), [])
    assert.deepEqual(parseMarksDocument('{"version":1}'), [])
  })

  it('keeps good records, drops bad ones, last write wins', () => {
    const doc = JSON.stringify({
      version: 1,
      marks: [
        { sessionId: 'a', hsva: [1, 0.1, 0.2, 1], updatedAt: '2026-01-01T00:00:00.000Z' },
        { sessionId: 'a', hsva: [2, 0.2, 0.3, 1], updatedAt: '2026-01-02T00:00:00.000Z' },
        { sessionId: 'bad', hsva: [1, 2, 3], updatedAt: '2026-01-01T00:00:00.000Z' },
        'nope',
      ],
    })
    const records = parseMarksDocument(doc)
    assert.equal(records.length, 1)
    assert.equal(records[0].sessionId, 'a')
    assert.deepEqual(records[0].hsva, [2, 0.2, 0.3, 1])
  })
})

describe('serializeMarksDocument', () => {
  it('stamps the version and ends with a newline', () => {
    const text = serializeMarksDocument([{ sessionId: 'a', hsva: [0, 0, 0, 1], updatedAt: '2026-01-01T00:00:00.000Z' }])
    const parsed = JSON.parse(text)
    assert.equal(parsed.version, 1)
    assert.equal(parsed.marks.length, 1)
    assert.ok(text.endsWith('\n'))
  })
})

describe('createMarksStore', () => {
  it('starts empty without a data directory and stays in memory', () => {
    const store = createMarksStore({})
    assert.equal(store.storage, 'memory')
    assert.equal(store.file, null)
    const result = store.set('s1', [10, 0.5, 0.5, 1])
    assert.equal(result.ok, true)
    assert.equal(store.list().length, 1)
  })

  it('persists a mark and reloads it in a new store', () => {
    const store = createMarksStore({ dataDir: dir, now: at('2026-01-01T00:00:00.000Z') })
    assert.equal(store.storage, 'file')
    store.set('s1', [120, 0.4, 0.6, 0.5])
    const file = join(dir, MARKS_FILE)
    assert.ok(existsSync(file))
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(raw.marks[0].sessionId, 's1')
    assert.deepEqual(raw.marks[0].hsva, [120, 0.4, 0.6, 0.5])

    const reloaded = createMarksStore({ dataDir: dir })
    assert.equal(reloaded.list().length, 1)
    assert.deepEqual(reloaded.list()[0].hsva, [120, 0.4, 0.6, 0.5])
  })

  it('clears a mark from memory and from the file', () => {
    const store = createMarksStore({ dataDir: dir })
    store.set('s2', [1, 0.1, 0.1, 1])
    store.clear('s2')
    assert.equal(store.list().some((record) => record.sessionId === 's2'), false)
    const reloaded = createMarksStore({ dataDir: dir })
    assert.equal(reloaded.list().some((record) => record.sessionId === 's2'), false)
  })

  it('starts empty when the file cannot be parsed, without throwing', () => {
    const broken = mkdtempSync(join(tmpdir(), 'session-colors-broken-'))
    try {
      writeFileSync(join(broken, MARKS_FILE), '{"marks": [', 'utf8')
      const store = createMarksStore({ dataDir: broken })
      assert.deepEqual(store.list(), [])
      // It can still accept a new mark: the bad document is replaced by a good one.
      assert.equal(store.set('fresh', [10, 0.5, 0.5, 1]).ok, true)
      assert.equal(createMarksStore({ dataDir: broken }).list().length, 1)
    } finally {
      rmSync(broken, { recursive: true, force: true })
    }
  })

  it('ignores a file larger than the bound instead of reading it', () => {
    const big = mkdtempSync(join(tmpdir(), 'session-colors-big-'))
    try {
      writeFileSync(join(big, MARKS_FILE), 'x'.repeat(2048), 'utf8')
      const warnings = []
      const store = createMarksStore({ dataDir: big, maxBytes: 1024, logger: { warn: (message) => warnings.push(message) } })
      assert.deepEqual(store.list(), [])
      assert.equal(warnings.length, 1)
    } finally {
      rmSync(big, { recursive: true, force: true })
    }
  })

  it('refuses a write that would exceed the bound and leaves the file alone', () => {
    const small = mkdtempSync(join(tmpdir(), 'session-colors-cap-'))
    try {
      const store = createMarksStore({ dataDir: small, maxBytes: 320 })
      const first = store.set('a', [1, 0.1, 0.1, 1])
      assert.equal(first.ok, true)
      const before = readFileSync(join(small, MARKS_FILE), 'utf8')
      const second = store.set('b', [2, 0.2, 0.2, 1])
      assert.equal(second.ok, true)
      assert.match(String(second.error), /1 MB bound|bound|exceed/i)
      assert.equal(readFileSync(join(small, MARKS_FILE), 'utf8'), before)
    } finally {
      rmSync(small, { recursive: true, force: true })
    }
  })

  it('leaves no temporary file behind, and ignores one left by a crash', () => {
    const crash = mkdtempSync(join(tmpdir(), 'session-colors-crash-'))
    try {
      const store = createMarksStore({ dataDir: crash })
      store.set('s3', [3, 0.3, 0.3, 1])
      assert.equal(existsSync(join(crash, `${MARKS_FILE}.tmp`)), false)
      // A crash between write and rename leaves a truncated temp file; the document itself is intact.
      writeFileSync(join(crash, `${MARKS_FILE}.tmp`), '{"marks": [', 'utf8')
      const reloaded = createMarksStore({ dataDir: crash })
      assert.equal(reloaded.list().length, 1)
      assert.equal(reloaded.list()[0].sessionId, 's3')
    } finally {
      rmSync(crash, { recursive: true, force: true })
    }
  })

  it('sorts newest first', () => {
    const isolated = mkdtempSync(join(tmpdir(), 'session-colors-sort-'))
    try {
      let tick = 0
      const store = createMarksStore({ dataDir: isolated, now: () => `2026-01-0${++tick}T00:00:00.000Z` })
      store.set('old', [0, 0, 0, 1])
      store.set('new', [0, 0, 0, 1])
      assert.deepEqual(store.list().map((record) => record.sessionId), ['new', 'old'])
    } finally {
      rmSync(isolated, { recursive: true, force: true })
    }
  })
})

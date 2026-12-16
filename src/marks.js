/**
 * The durable marks store: one JSON document, bounded and written atomically.
 *
 * A mark is only a colour keyed by session id. This module never reads a session,
 * a title, or a message — it accepts an id string and four numbers, and it drops
 * anything that is not exactly that. Everything here degrades: a missing data
 * directory keeps the marks for the life of the process, and a file it cannot
 * parse starts empty instead of throwing into the Host.
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

/** Document name inside the configured data directory. */
export const MARKS_FILE = 'marks.json'

/** Hard bound on the document; a write that would exceed it is refused. */
export const MAX_FILE_BYTES = 1024 * 1024

/** Version stamped into the document so a future format can be recognised. */
export const DOCUMENT_VERSION = 1

/** Longest session id accepted; DSH ids are short, and this stops a hostile body growing the file. */
const MAX_SESSION_ID = 200

/**
 * Accept an HSVA quadruple.
 * @param value - candidate, normally `[h, s, v, a]`.
 * @returns a frozen copy of the four numbers, or undefined when any part is out of range.
 */
export function normalizeHsva(value) {
  if (!Array.isArray(value) || value.length !== 4) return undefined
  const [h, s, v, a] = value
  for (const part of [h, s, v, a]) {
    if (typeof part !== 'number' || !Number.isFinite(part)) return undefined
  }
  if (h < 0 || h > 360) return undefined
  if (s < 0 || s > 1 || v < 0 || v > 1 || a < 0 || a > 1) return undefined
  return [h, s, v, a]
}

/**
 * Accept one stored record.
 * @param value - candidate `{ sessionId, hsva, updatedAt }`.
 * @returns the normalised record, or undefined when a field is missing or malformed.
 */
export function normalizeRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const sessionId = value.sessionId
  if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > MAX_SESSION_ID) return undefined
  const hsva = normalizeHsva(value.hsva)
  if (hsva === undefined) return undefined
  const updatedAt = value.updatedAt
  if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt))) return undefined
  return { sessionId, hsva, updatedAt }
}

/**
 * Parse a whole document, keeping only well-formed records.
 * A later record for the same session supersedes an earlier one.
 * @param raw - file contents.
 * @returns the surviving records, or an empty list when the document is not readable.
 */
export function parseMarksDocument(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  if (!Array.isArray(parsed.marks)) return []
  const byId = new Map()
  for (const candidate of parsed.marks) {
    const record = normalizeRecord(candidate)
    if (record !== undefined) byId.set(record.sessionId, record)
  }
  return [...byId.values()]
}

/**
 * Serialise records into the file format.
 * @param records - normalised records.
 * @returns the exact text written to disk, newline-terminated.
 */
export function serializeMarksDocument(records) {
  return `${JSON.stringify({ version: DOCUMENT_VERSION, marks: records }, null, 2)}\n`
}

/** True when the configured path is usable as a data directory. */
export function usableDataDir(dataDir) {
  return typeof dataDir === 'string' && dataDir.trim() !== '' && isAbsolute(dataDir)
}

/**
 * Create the process's view of the marks.
 * @param options - `dataDir` (absolute, enables durability), clock, and an optional logger.
 * @returns the store the routes call.
 */
export function createMarksStore(options = {}) {
  const { dataDir, now = () => new Date().toISOString(), logger, maxBytes = MAX_FILE_BYTES } = options
  const file = usableDataDir(dataDir) ? join(dataDir, MARKS_FILE) : null
  let records = []
  let lastError = ''

  const warn = (message) => {
    try {
      logger?.warn?.(message)
    } catch {
      // A logger that throws must not cost the store.
    }
  }

  if (file !== null) {
    try {
      if (statSync(file).size > maxBytes) throw new Error(`marks file exceeds ${maxBytes} bytes; starting empty`)

      records = parseMarksDocument(readFileSync(file, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        lastError = String(error?.message ?? error)
        warn(`[dsh-session-colors] ${lastError}`)
      }
    }
  }

  /** Persist the whole document after an in-memory change. */
  function persist() {
    if (file === null) return
    const text = serializeMarksDocument(records)
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      lastError = 'marks would exceed the 1 MB bound; change not saved'
      warn(`[dsh-session-colors] ${lastError}`)
      return
    }
    try {
      mkdirSync(dirname(file), { recursive: true })
      const temporary = `${file}.tmp`
      writeFileSync(temporary, text, 'utf8')
      renameSync(temporary, file)
      lastError = ''
    } catch (error) {
      lastError = String(error?.message ?? error)
      warn(`[dsh-session-colors] could not write marks: ${lastError}`)
    }
  }

  return {
    /** Absolute path of the document, or null in memory-only mode. */
    file,
    /** `file` when the document is durable, `memory` otherwise. */
    storage: file === null ? 'memory' : 'file',
    /** Last write error, empty when the store is healthy. */
    error: () => lastError,
    /** All records, newest first. */
    list() {
      return [...records].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    },
    /**
     * Set or replace one mark.
     * @param sessionId - session the colour belongs to.
     * @param hsva - four numbers in range.
     * @returns the store's new view.
     */
    set(sessionId, hsva) {
      if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > MAX_SESSION_ID) {
        return { ok: false, error: 'sessionId is required', marks: this.list() }
      }
      const color = normalizeHsva(hsva)
      if (color === undefined) return { ok: false, error: 'hsva must be [h, s, v, a] in range', marks: this.list() }
      records = records.filter((record) => record.sessionId !== sessionId)
      records.push({ sessionId, hsva: color, updatedAt: now() })
      persist()
      return { ok: true, marks: this.list(), error: lastError === '' ? undefined : lastError }
    },
    /**
     * Remove one mark.
     * @param sessionId - session to clear.
     * @returns the store's new view.
     */
    clear(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') {
        return { ok: false, error: 'sessionId is required', marks: this.list() }
      }
      const before = records.length
      records = records.filter((record) => record.sessionId !== sessionId)
      if (records.length !== before) persist()
      return { ok: true, marks: this.list(), error: lastError === '' ? undefined : lastError }
    },
  }
}

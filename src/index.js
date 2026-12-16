/**
 * Session colours, Host half.
 *
 * Owns the durable store and exactly one route family, `/plugins/dsh-session-colors/marks`:
 *   GET     → every mark plus the palette the picker should offer
 *   POST    → set one mark   (also PUT)
 *   PUT     → set one mark
 *   DELETE  → clear one mark
 *
 * Every request passes the Host's own credential fence first — the same admission the
 * `/api` transport uses (`connection.requestRejection` on 0.2.x, `connection.admit` on 0.3.x)
 * — so a reverse proxy that makes every peer look like 127.0.0.1 cannot read or write marks. No
 * outbound network: this half imports only node:fs, node:path and Schemastery.
 *
 * A mark is a colour keyed by session id. This half never reads a session, its
 * title or its messages, never changes another plugin's config, and never throws
 * into the Host: every failure degrades to "no durable store" and a log line.
 */
import z from '@deepseek-ai/schemastery'
import { createMarksStore, usableDataDir, normalizeHsva } from './marks.js'

/** Mount name, kept in sync with package.json and cordis.patch.yml. */
export const name = 'dsh-session-colors'

/** Routes are registered once `webServer` and `connection` are composed. */
export const inject = []

/** Route family owned by this plugin; the browser half uses the same constant. */
export const ROUTE_PREFIX = '/plugins/dsh-session-colors'
export const MARKS_PATH = `${ROUTE_PREFIX}/marks`

/** Request bodies carry one id and four numbers. */
const BODY_CAP = 64 * 1024

/** Twelve theme-adjacent colours, offered when the profile does not configure a palette. */
export const DEFAULT_PALETTE = Object.freeze([
  '#e5484d',
  '#f76b15',
  '#ffb224',
  '#99d52a',
  '#46a758',
  '#12a594',
  '#00a2c7',
  '#0091ff',
  '#3e63dd',
  '#6e56cf',
  '#ab4aba',
  '#d6409f',
])

const HEX = /^#[0-9a-fA-F]{6}$/

/**
 * Plugin config. `dataDir` is the profile owner's absolute path; without it the
 * marks live only for the life of the process (a warning says so once).
 */
export const Config = z.object({
  dataDir: z.string()
    .description('Absolute path to the profile-owned dsh-session-colors data directory. Absent: marks live for this process only.')
    .required(false),
  palette: z.array(z.string())
    .description('Colours offered by the picker.')
    .default(DEFAULT_PALETTE),
  chipStyle: z.union([z.const('bar'), z.const('dot')])
    .description('Sidebar mark: a full-height bar or a dot.')
    .default('bar'),
})

/** JSON response helper, matching the Host's no-store convention. */
function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** Normalise the configured palette: valid hex strings only, fallback to the defaults. */
export function resolvePalette(palette) {
  if (!Array.isArray(palette)) return [...DEFAULT_PALETTE]
  const colors = palette.filter((entry) => typeof entry === 'string' && HEX.test(entry))
  return colors.length > 0 ? colors : [...DEFAULT_PALETTE]
}

/**
 * Read a JSON object body, bounded.
 * @param req - request stream.
 * @returns the parsed object.
 * @throws with a `status` for the route to answer.
 */
async function readJsonBody(req) {
  const contentType = String(req.headers?.['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw Object.assign(new Error('content-type must be application/json'), { status: 415 })
  }
  const declared = Number(req.headers?.['content-length'] ?? 0)
  if (Number.isFinite(declared) && declared > BODY_CAP) {
    throw Object.assign(new Error('request body too large'), { status: 413 })
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > BODY_CAP) throw Object.assign(new Error('request body too large'), { status: 413 })
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('body must be an object')
    return value
  } catch (error) {
    throw Object.assign(error, { status: 400 })
  }
}

/**
 * Build the per-request credential fence from the Host's connection service.
 *
 * On this release (0.2.2-rc.3) a plugin route is fenced by calling
 * `connection.requestRejection(req)`, which returns 401, 403 or undefined.
 * A build that cannot answer is closed rather than open: the brief targets rc.3
 * and asks for the acceptance suite to be re-run after an upgrade.
 * @param connection - the host `connection` service, when present.
 * @returns a request-to-status function.
 */
/**
 * Build the per-request credential fence from the Host's connection service.
 *
 * Two host generations are supported without guessing:
 * - 0.2.x has a self-contained `connection.requestRejection(req)` returning a status or undefined.
 * - 0.3.0 removed it; `connection.admit(req)` returns `{ rejection }` or `{ peer }`. That method
 *   reads `connection.authentication`, which the route-owning fiber must declare in its inject list
 *   (Cordis 4.x inject entries are all required, so it is added only when `ctx.get` finds it).
 * Anything else — a missing or throwing service — closes with 403 rather than accepting.
 * @param connection - the host `connection` service, when present.
 * @returns a request-to-status function.
 */
export function fenceOf(connection) {
  return function fence(req) {
    try {
      if (connection === undefined || connection === null) return 403
      if (typeof connection.requestRejection === 'function') {
        const rejection = connection.requestRejection(req)
        return rejection === undefined || rejection === null ? undefined : Number(rejection)
      }
      if (typeof connection.admit === 'function') {
        const admission = connection.admit(req)
        if (admission !== undefined && admission !== null
          && typeof admission === 'object' && 'rejection' in admission) {
          return Number(admission.rejection)
        }
        return undefined
      }
      return 403
    } catch {
      return 403
    }
  }
}

/** One session id from a query string or a JSON body. */
function sessionIdOf(req, body) {
  // Parse the query without a URL base so the shipped source contains no URL literal at all.
  const raw = String(req.url ?? '')
  const queryPart = raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : ''
  const query = new URLSearchParams(queryPart).get('sessionId')
  if (typeof query === 'string' && query !== '') return query
  const value = body?.sessionId
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * Build the `/marks` handler.
 * @param store - marks store.
 * @param settings - resolved palette and chip style.
 * @param fence - credential fence from {@link fenceOf}.
 * @returns an async Node request handler.
 */
export function createMarksHandler(store, settings, fence) {
  return async function handle(req, res) {
    const rejection = fence(req)
    if (rejection !== undefined) {
      res.statusCode = rejection
      res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
      return
    }
    const view = () => ({
      marks: store.list(),
      palette: settings.palette,
      chipStyle: settings.chipStyle,
      storage: store.storage,
      ...(store.error() === '' ? {} : { error: store.error() }),
    })
    try {
      if (req.method === 'GET') {
        sendJson(res, 200, view())
        return
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        const body = await readJsonBody(req)
        const sessionId = sessionIdOf(req, body)
        if (sessionId === undefined) {
          sendJson(res, 400, { error: 'sessionId is required' })
          return
        }
        if (normalizeHsva(body.hsva) === undefined) {
          sendJson(res, 400, { error: 'hsva must be [h, s, v, a] in range' })
          return
        }
        const result = store.set(sessionId, body.hsva)
        if (!result.ok) {
          sendJson(res, 400, { error: result.error })
          return
        }
        sendJson(res, 200, view())
        return
      }
      if (req.method === 'DELETE') {
        // A DELETE body is not guaranteed to survive every proxy; the query wins.
        const body = await readJsonBody(req).catch(() => undefined)
        const sessionId = sessionIdOf(req, body)
        if (sessionId === undefined) {
          sendJson(res, 400, { error: 'sessionId is required' })
          return
        }
        const result = store.clear(sessionId)
        if (!result.ok) {
          sendJson(res, 400, { error: result.error })
          return
        }
        sendJson(res, 200, view())
        return
      }
      res.statusCode = 405
      res.setHeader('allow', 'GET, POST, PUT, DELETE')
      res.end('method not allowed')
    } catch (error) {
      sendJson(res, error?.status ?? 500, { error: error?.status ? error.message : 'internal error' })
    }
  }
}

/**
 * Register the store and its route for one Host lifetime.
 * @param ctx - Host context.
 * @param config - resolved plugin config.
 */
export function apply(ctx, config = {}) {
  try {
    if (ctx === undefined || ctx === null || typeof ctx.inject !== 'function') return
    const settings = {
      palette: resolvePalette(config?.palette),
      chipStyle: config?.chipStyle === 'dot' ? 'dot' : 'bar',
    }
    if (!usableDataDir(config?.dataDir)) {
      try {
        ctx.logger?.warn?.('[dsh-session-colors] no dataDir configured; marks live for this process only')
      } catch {
        // Logging is optional.
      }
    }
    const store = createMarksStore({ dataDir: config?.dataDir, logger: ctx.logger })
    const loaded = store.list().length
    try {
      ctx.logger?.info?.(`[dsh-session-colors] loaded ${loaded} marks (${store.storage})`)
    } catch {
      // Logging is optional.
    }

    // Wait for the two services the route needs, then probe for the separate credential service
    // that DSH 0.3.0's `connection.admit()` reads. Cordis 4.x inject entries are all required, so
    // `connection.authentication` is declared in the route-owning fiber only when this host has it;
    // on 0.2.2 the connection service is self-contained and injecting it would keep the fiber idle.
    ctx.inject(['webServer', 'connection'], (connectionCtx) => {
      const hasAuthentication = connectionCtx !== null && connectionCtx !== undefined
        && typeof connectionCtx.get === 'function'
        && connectionCtx.get('connection.authentication') !== undefined
      const registerRoutes = (routeCtx) => {
        try {
          const webServer = routeCtx?.webServer
          if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') return
          const fence = fenceOf(routeCtx?.connection)
          const handler = createMarksHandler(store, settings, fence)
          const register = () => webServer.register({ kind: 'exact', path: MARKS_PATH, auth: 'required', handler })
          if (typeof routeCtx.effect === 'function') routeCtx.effect(register, `dsh-session-colors: ${MARKS_PATH}`)
          else register()
        } catch {
          // No route: the browser half reports "unavailable" and the Host is untouched.
        }
      }
      if (hasAuthentication) {
        connectionCtx.inject(['webServer', 'connection', 'connection.authentication'], registerRoutes)
      } else {
        registerRoutes(connectionCtx)
      }
    })
  } catch {
    // Never let this half break the Host boot.
  }
}

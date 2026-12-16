/**
 * Session colours, browser half.
 *
 * Two surfaces, both through public slots; no shipped file is touched and no DOM is patched:
 *
 * - `conversation.composer.dock` carries the control: a palette icon for an unmarked session, a
 *   swatch for a marked one, and the picker panel it opens. rc.3 renders that slot only in the
 *   `composer` variant (a conversation that already has messages); a front page or a new chat keeps
 *   the `hero` composer, where the dock container exists but the slot inside never renders.
 * - `shell.overlay` carries the sidebar marks: a frame-wide, click-through layer clipped
 *   to the sidebar's scroll container, on which one bar (or dot) is painted per marked row.
 *   The session list has no per-row slot on this release — its row slots exist only in the
 *   slot contract type — so the layer reads rows by their `data-row-key="session:<id>"`,
 *   which is the identity the sidebar itself writes. Every step is guarded: an unreadable
 *   row is skipped, the layer never accepts pointer events, and a future DSH change can at
 *   worst stop the marks from appearing.
 *
 * The marks themselves are Host-side (`GET/PUT/DELETE /plugins/dsh-session-colors/marks`),
 * so they survive a restart. Colours are stored as HSVA and alpha round-trips exactly; the
 * hex and RGB views are derived for display only.
 *
 * Failure behaviour: if the route cannot be reached the panel says so in one line and the UI
 * keeps working, holding the marks for the life of the page.
 */
window.__ModuleLoader__.load({
  id: '@npmghost/dsh-session-colors',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const h = React.createElement
    let createPortal
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      createPortal = undefined
    }

    const NS = 'sessionColor'
    const ROUTE = '/plugins/dsh-session-colors/marks'
    const DEFAULT_PALETTE = Object.freeze([
      '#e5484d', '#f76b15', '#ffb224', '#99d52a', '#46a758', '#12a594',
      '#00a2c7', '#0091ff', '#3e63dd', '#6e56cf', '#ab4aba', '#d6409f',
    ])
    const BAR_WIDTH = 3
    const DOT_SIZE = 8
    const HEX = /^#[0-9a-fA-F]{6}$/

    //#region colour
    const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

    /**
     * Accept an HSVA quadruple.
     * @param {unknown} value candidate.
     * @returns {[number, number, number, number] | undefined} normalised colour.
     */
    function normalizeHsva(value) {
      if (!Array.isArray(value) || value.length !== 4) return undefined
      const parts = value.map((part) => (typeof part === 'number' && Number.isFinite(part) ? part : Number.NaN))
      if (parts.some((part) => Number.isNaN(part))) return undefined
      const [rawH, s, v, a] = parts
      if (s < 0 || s > 1 || v < 0 || v > 1 || a < 0 || a > 1) return undefined
      return [((rawH % 360) + 360) % 360, s, v, a]
    }

    /** HSV → RGB, each 0..255. */
    function hsvToRgb(hue, saturation, value) {
      const hh = (((hue % 360) + 360) % 360) / 60
      const chroma = value * saturation
      const x = chroma * (1 - Math.abs((hh % 2) - 1))
      const m = value - chroma
      const sector = Math.floor(hh) % 6
      const [r, g, b] = [
        [chroma, x, 0], [x, chroma, 0], [0, chroma, x],
        [0, x, chroma], [x, 0, chroma], [chroma, 0, x],
      ][sector]
      return [
        Math.round((r + m) * 255),
        Math.round((g + m) * 255),
        Math.round((b + m) * 255),
      ]
    }

    /** RGB (0..255) → HSV (h 0..360, s/v 0..1). */
    function rgbToHsv(red, green, blue) {
      const r = clamp(red, 0, 255) / 255
      const g = clamp(green, 0, 255) / 255
      const b = clamp(blue, 0, 255) / 255
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const delta = max - min
      let hue = 0
      if (delta !== 0) {
        if (max === r) hue = 60 * (((g - b) / delta) % 6)
        else if (max === g) hue = 60 * ((b - r) / delta + 2)
        else hue = 60 * ((r - g) / delta + 4)
      }
      return [((hue % 360) + 360) % 360, max === 0 ? 0 : delta / max, max]
    }

    /** The CSS colour a mark renders as. */
    function cssOf(hsva) {
      const [r, g, b] = hsvToRgb(hsva[0], hsva[1], hsva[2])
      return `rgba(${r}, ${g}, ${b}, ${hsva[3]})`
    }

    /** `#RRGGBB` for display; alpha is carried by the separate input. */
    function toHex(hsva) {
      const [r, g, b] = hsvToRgb(hsva[0], hsva[1], hsva[2])
      return `#${[r, g, b].map((part) => part.toString(16).padStart(2, '0')).join('')}`
    }

    /** `#RRGGBBAA` for a colour with transparency. */
    function toHex8(hsva) {
      const alpha = Math.round(clamp(hsva[3], 0, 1) * 255).toString(16).padStart(2, '0')
      return `${toHex(hsva)}${alpha}`
    }

    /**
     * Parse `#RGB`, `#RRGGBB` or `#RRGGBBAA`.
     * @param {string} text candidate.
     * @param {number} [fallbackAlpha] alpha to use when the text carries none.
     * @returns {[number, number, number, number] | undefined} colour.
     */
    function parseHex(text, fallbackAlpha = 1) {
      const raw = String(text ?? '').trim()
      const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(raw)
      if (match === null) return undefined
      let digits = match[1]
      if (digits.length === 3) digits = digits.split('').map((part) => part + part).join('')
      const red = parseInt(digits.slice(0, 2), 16)
      const green = parseInt(digits.slice(2, 4), 16)
      const blue = parseInt(digits.slice(4, 6), 16)
      const alpha = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : fallbackAlpha
      return normalizeHsva([...rgbToHsv(red, green, blue), alpha])
    }

    /** RGBA as shown in the picker's inputs: r/g/b 0..255, a 0..100. */
    function rgbaOf(hsva) {
      const [r, g, b] = hsvToRgb(hsva[0], hsva[1], hsva[2])
      return [r, g, b, Math.round(clamp(hsva[3], 0, 1) * 100)]
    }
    //#endregion

    //#region store
    /**
     * The browser's view of the marks route.
     * @param {{fetcher?: typeof fetch, route?: string}} [options] test seams.
     */
    function createStore(options = {}) {
      const route = options.route ?? ROUTE
      const fetcher = options.fetcher ?? ((input, init) => fetch(input, init))
      let state = { status: 'loading', marks: {}, palette: [...DEFAULT_PALETTE], chipStyle: 'bar', error: '' }
      const listeners = new Set()
      let running = false
      let retryTimer
      let attempts = 0
      const writeTimers = new Map()

      const publish = (next) => {
        state = { ...state, ...next }
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch {
            // A broken subscriber must not break the store.
          }
        }
      }

      const adopt = (body) => {
        const marks = {}
        const records = Array.isArray(body?.marks) ? body.marks : []
        for (const record of records) {
          if (record === null || typeof record !== 'object') continue
          if (typeof record.sessionId !== 'string' || record.sessionId === '') continue
          const hsva = normalizeHsva(record.hsva)
          if (hsva === undefined) continue
          marks[record.sessionId] = {
            hsva,
            updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
          }
        }
        const palette = Array.isArray(body?.palette)
          ? body.palette.filter((entry) => typeof entry === 'string' && HEX.test(entry))
          : []
        publish({
          status: 'ready',
          marks,
          palette: palette.length > 0 ? palette : [...DEFAULT_PALETTE],
          chipStyle: body?.chipStyle === 'dot' ? 'dot' : 'bar',
          error: typeof body?.error === 'string' ? body.error : '',
        })
        attempts = 0
      }

      const scheduleRetry = () => {
        if (!running || retryTimer !== undefined || attempts >= 6) return
        const wait = Math.min(15000, 1000 * 2 ** attempts)
        attempts += 1
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          void load()
        }, wait)
      }

      const fail = (error) => {
        publish({ status: 'unreachable', error: String(error?.message ?? error) })
        scheduleRetry()
      }

      async function load() {
        try {
          const response = await fetcher(route, { headers: { accept: 'application/json' }, cache: 'no-store' })
          if (!response.ok) throw new Error(`marks route answered ${response.status}`)
          adopt(await response.json())
        } catch (error) {
          fail(error)
        }
      }

      async function write(method, body, path) {
        try {
          const init = { method, headers: { accept: 'application/json' }, cache: 'no-store' }
          if (body !== undefined) {
            init.headers['content-type'] = 'application/json'
            init.body = JSON.stringify(body)
          }
          const response = await fetcher(path ?? route, init)
          if (!response.ok) throw new Error(`marks route answered ${response.status}`)
          adopt(await response.json())
        } catch (error) {
          fail(error)
        }
      }

      return {
        MARKS_ROUTE: route,
        getSnapshot: () => state,
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        start() {
          if (running) return
          running = true
          void load()
        },
        stop() {
          running = false
          if (retryTimer !== undefined) clearTimeout(retryTimer)
          retryTimer = undefined
          for (const timer of writeTimers.values()) clearTimeout(timer)
          writeTimers.clear()
        },
        /**
         * Set one mark. The local state changes at once and the request is coalesced, so dragging
         * the picker across the saturation field sends one write instead of one per frame.
         */
        set(sessionId, hsva) {
          const color = normalizeHsva(hsva)
          if (typeof sessionId !== 'string' || sessionId === '' || color === undefined) return
          const marks = {
            ...state.marks,
            [sessionId]: { hsva: color, updatedAt: new Date().toISOString() },
          }
          publish({ marks })
          const pending = writeTimers.get(sessionId)
          if (pending !== undefined) clearTimeout(pending)
          writeTimers.set(sessionId, setTimeout(() => {
            writeTimers.delete(sessionId)
            const record = state.marks[sessionId]
            if (record === undefined) return
            void write('PUT', { sessionId, hsva: record.hsva })
          }, 180))
        },
        clear(sessionId) {
          if (typeof sessionId !== 'string' || sessionId === '') return
          const pending = writeTimers.get(sessionId)
          if (pending !== undefined) clearTimeout(pending)
          writeTimers.delete(sessionId)
          const marks = { ...state.marks }
          delete marks[sessionId]
          publish({ marks })
          void write('DELETE', undefined, `${route}?sessionId=${encodeURIComponent(sessionId)}`)
        },
      }
    }
    //#endregion

    //#region ui helpers
    const T = {
      add: 'Add a colour mark',
      change: 'Change the colour mark',
      title: 'Session colour',
      clear: 'Clear',
      close: 'Close',
      hue: 'Hue',
      alpha: 'Alpha',
      hex: 'Hex',
      recently: 'Recently used',
      unavailable: 'Colour marks are unavailable — changes stay in this page.',
      loading: 'Loading colour marks…',
      plain: 'No colour',
      layer: 'Session colour marks',
    }

    const swatchStyle = (hsva, size) => ({
      width: `${size}px`,
      height: `${size}px`,
      borderRadius: '4px',
      background: cssOf(hsva),
      border: '1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.18))',
      boxSizing: 'border-box',
      flex: 'none',
    })

    function PaletteIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 1.5, y: 2.5, width: 4, height: 11, rx: 2, fill: 'currentColor', opacity: 0.9 }),
        h('rect', { x: 6, y: 2.5, width: 4, height: 11, rx: 2, fill: 'currentColor', opacity: 0.6 }),
        h('rect', { x: 10.5, y: 2.5, width: 4, height: 11, rx: 2, fill: 'currentColor', opacity: 0.35 }))
    }

    function iconButton(props) {
      return h('button', {
        key: props.key,
        type: 'button',
        title: props.title,
        'aria-label': props.title,
        onClick: props.onClick,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '28px',
          height: '28px',
          padding: 0,
          border: 'none',
          borderRadius: 'var(--dsw-radius-sm, 6px)',
          background: 'transparent',
          color: 'var(--dsw-alias-label-secondary, #aab4c3)',
          cursor: 'pointer',
        },
      }, props.children)
    }

    /**
     * Effective stacking level of an element's neighbourhood.
     *
     * A fixed layer portaled to `document.body` paints in body order, so a phone drawer that raises
     * the sidebar above the frame would hide the marks. Walking the positioned ancestors and using
     * one level above the highest one keeps the marks on top of the list without out-ranking modals.
     */
    function stackLevelOf(start) {
      let level = 1
      for (let node = start; node !== null && node !== undefined; node = node.parentElement) {
        const style = window.getComputedStyle(node)
        if (style.position !== 'static') {
          const zIndex = Number(style.zIndex)
          if (Number.isFinite(zIndex) && zIndex > level) level = zIndex
        }
      }
      return level + 1
    }

    /** Pointer-drag helper over a rectangular control; calls back with 0..1 x/y. */
    function dragProps(ref, onMove) {
      const apply = (event) => {
        const rect = ref.current?.getBoundingClientRect()
        if (rect === undefined || rect.width === 0 || rect.height === 0) return
        onMove(
          clamp((event.clientX - rect.left) / rect.width, 0, 1),
          clamp(1 - (event.clientY - rect.top) / rect.height, 0, 1),
        )
      }
      return {
        onPointerDown: (event) => {
          event.currentTarget.setPointerCapture?.(event.pointerId)
          apply(event)
        },
        onPointerMove: (event) => {
          if (event.buttons === 0) return
          apply(event)
        },
      }
    }

    //#endregion

    //#region picker
    /**
     * The colour picker panel. HSVA is the source of truth; hex and RGBA are derived.
     * @param {*} props component props.
     */
    function PickerPanel(props) {
      const { colors, recents, status, error, start, anchor, onChange, onClear, onClose, t } = props
      const [hsva, setHsva] = React.useState(start)
      const [hexText, setHexText] = React.useState(toHex(start))
      const svRef = React.useRef(null)
      const hueRef = React.useRef(null)
      const alphaRef = React.useRef(null)
      const panelRef = React.useRef(null)

      const commit = (next) => {
        const color = normalizeHsva(next)
        if (color === undefined) return
        setHsva(color)
        setHexText(toHex(color))
        onChange(color)
      }

      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose()
          }
        }
        const onOutside = (event) => {
          if (!panelRef.current?.contains(event.target)) onClose()
        }
        document.addEventListener('keydown', onKey, true)
        document.addEventListener('pointerdown', onOutside, true)
        return () => {
          document.removeEventListener('keydown', onKey, true)
          document.removeEventListener('pointerdown', onOutside, true)
        }
      }, [onClose])

      const panelWidth = 236
      const left = Math.max(8, Math.min(window.innerWidth - panelWidth - 8, anchor.right - panelWidth))
      const estimatedHeight = 392
      const below = anchor.bottom + 8
      const top = below + estimatedHeight > window.innerHeight - 8
        ? Math.max(8, anchor.top - estimatedHeight - 8)
        : below

      const rgb = hsvToRgb(hsva[0], hsva[1], hsva[2])
      const rgba = rgbaOf(hsva)

      const panel = h('div', {
        ref: panelRef,
        role: 'dialog',
        'aria-label': t('title'),
        style: {
          position: 'fixed',
          left: `${left}px`,
          top: `${top}px`,
          width: `${panelWidth}px`,
          zIndex: 1000,
          padding: '10px',
          borderRadius: 'var(--dsw-radius-md, 8px)',
          border: '1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.18))',
          background: 'var(--dsw-alias-bg-elevated, #20242b)',
          color: 'var(--dsw-alias-label-primary, #e8edf5)',
          boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
          font: 'inherit',
          fontSize: '12px',
          lineHeight: '16px',
        },
      }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' } }, [
          h('span', { key: 't', style: { fontWeight: 600 } }, t('title')),
          iconButton({ key: 'x', title: t('close'), onClick: onClose, children: '×' }),
        ]),
        h('div', {
          key: 'sv',
          ref: svRef,
          'aria-hidden': 'true',
          ...dragProps(svRef, (x, y) => commit([hsva[0], x, y, hsva[3]])),
          style: {
            position: 'relative',
            height: '120px',
            borderRadius: '6px',
            cursor: 'crosshair',
            touchAction: 'none',
            background: `linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]}))`,
          },
        }),
        h('div', { key: 'hue', ref: hueRef, ...dragProps(hueRef, (x) => commit([Math.round(x * 360), hsva[1], hsva[2], hsva[3]])), style: { position: 'relative', height: '12px', marginTop: '10px', borderRadius: '6px', cursor: 'pointer', touchAction: 'none', background: 'linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)' } }),
        h('div', { key: 'alpha', ref: alphaRef, ...dragProps(alphaRef, (x, y) => commit([hsva[0], hsva[1], hsva[2], Math.round(x * 100) / 100])), style: { position: 'relative', height: '12px', marginTop: '8px', borderRadius: '6px', cursor: 'pointer', touchAction: 'none', background: `linear-gradient(to right, rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0), rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})), repeating-conic-gradient(#888 0% 25%, #ccc 0% 50%) 50% / 8px 8px` } }),
        h('div', { key: 'inputs', style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '4px', marginTop: '10px' } }, [
          ...['R', 'G', 'B', 'A%'].map((label, index) => h('label', { key: label, style: { display: 'flex', flexDirection: 'column', gap: '2px', color: 'var(--dsw-alias-label-tertiary, #8b98ab)' } }, [
            h('span', { key: 'l' }, label),
            h('input', {
              key: 'i',
              type: 'number',
              min: 0,
              max: index === 3 ? 100 : 255,
              value: rgba[index],
              onChange: (event) => {
                const value = Number(event.target.value)
                if (!Number.isFinite(value)) return
                if (index === 3) {
                  commit([hsva[0], hsva[1], hsva[2], clamp(value, 0, 100) / 100])
                  return
                }
                const next = [...rgb]
                next[index] = Math.round(clamp(value, 0, 255))
                const [hue, saturation, brightness] = rgbToHsv(next[0], next[1], next[2])
                commit([hue, saturation, brightness, hsva[3]])
              },
              style: { width: '100%', boxSizing: 'border-box', padding: '3px 4px', borderRadius: '4px', border: '1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.18))', background: 'var(--dsw-alias-bg-module-platform, rgba(255,255,255,0.05))', color: 'inherit', font: 'inherit' },
            }),
          ])),
        ]),
        h('label', { key: 'hex', style: { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '8px' } }, [
          h('span', { key: 'l', style: { color: 'var(--dsw-alias-label-tertiary, #8b98ab)' } }, t('hex')),
          h('input', {
            key: 'i',
            type: 'text',
            spellCheck: false,
            value: hexText,
            onChange: (event) => {
              setHexText(event.target.value)
              const parsed = parseHex(event.target.value, hsva[3])
              if (parsed !== undefined) commit(parsed)
            },
            onBlur: () => setHexText(toHex(hsva)),
            style: { flex: 1, padding: '3px 6px', borderRadius: '4px', border: '1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.18))', background: 'var(--dsw-alias-bg-module-platform, rgba(255,255,255,0.05))', color: 'inherit', font: 'inherit' },
          }),
        ]),
        h('div', { key: 'swatches', style: { display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '4px', marginTop: '10px' } },
          colors.map((hex) => {
            const color = parseHex(hex, 1)
            const selected = color !== undefined && toHex(color).toLowerCase() === toHex(hsva).toLowerCase()
            return h('button', {
              key: hex,
              type: 'button',
              title: hex,
              'aria-label': hex,
              onClick: () => { if (color !== undefined) commit([color[0], color[1], color[2], hsva[3]]) },
              style: { height: '18px', padding: 0, borderRadius: '4px', cursor: 'pointer', background: hex, border: selected ? '2px solid var(--dsw-alias-label-primary, #e8edf5)' : '1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.18))' },
            })
          }),
        ),
        recents.length > 0
          ? h('div', { key: 'recents', style: { marginTop: '10px' } }, [
            h('div', { key: 'l', style: { color: 'var(--dsw-alias-label-tertiary, #8b98ab)', marginBottom: '4px' } }, t('recently')),
            h('div', { key: 'r', style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } },
              recents.map((entry) => h('button', {
                key: entry.key,
                type: 'button',
                title: toHex(entry.hsva),
                'aria-label': toHex(entry.hsva),
                onClick: () => commit(entry.hsva),
                style: { width: '18px', height: '18px', padding: 0, borderRadius: '50%', cursor: 'pointer', background: cssOf(entry.hsva), border: '1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.18))' },
              }))),
          ])
          : null,
        h('div', { key: 'foot', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '10px', gap: '8px' } }, [
          h('button', {
            key: 'clear',
            type: 'button',
            onClick: onClear,
            style: { padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.18))', background: 'transparent', color: 'inherit', font: 'inherit' },
          }, t('clear')),
          h('span', {
            key: 'status',
            role: 'status',
            style: { flex: 1, textAlign: 'right', color: status === 'ready' ? 'var(--dsw-alias-label-tertiary, #8b98ab)' : 'var(--dsw-alias-state-warning-primary, #d8a13a)' },
          }, status === 'ready' ? '' : status === 'loading' ? t('loading') : t('unavailable')),
        ]),
        error !== '' && status !== 'ready'
          ? h('div', { key: 'error', title: error, style: { marginTop: '4px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, #8b98ab)' } }, error.slice(0, 120))
          : null,
      ])

      if (createPortal === undefined) {
        try { console.warn('[dsh-session-colors] react-dom portal unavailable; the picker can clip inside the composer dock') } catch {}
        return panel
      }
      return createPortal(panel, document.body)
    }

    /**
     * The colour control: palette icon when unmarked, the current swatch when marked.
     *
     * It sits in `conversation.composer.dock`, which this release renders only in the `composer`
     * variant — the composer of a conversation that already has messages. A front page or a new
     * chat is the `hero` variant: the dock container is in the DOM but the slot never renders, so
     * the control is legitimately absent there.
     */
    function ColorControl(props) {
      const { store, t } = props
      const sessionId = typeof props.sessionId === 'string'
        ? props.sessionId
        : typeof props.session?.id === 'string'
          ? props.session?.id
          : typeof props.args?.sessionId === 'string' ? props.args.sessionId : undefined
      if (typeof window !== 'undefined' && window.__DSH_SESSION_COLORS_STRICT__ === true && typeof sessionId !== 'string') {
        try { console.error('[dsh-session-colors] control has no session id; props=' + Object.keys(props).join(',')) } catch {}
      }
      const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
      const [open, setOpen] = React.useState(false)
      const buttonRef = React.useRef(null)
      const closePicker = React.useCallback(() => setOpen(false), [])
      const recents = React.useMemo(() => {
        const seen = new Set()
        const list = []
        for (const record of Object.values(snapshot.marks).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))) {
          const key = toHex(record.hsva)
          if (seen.has(key)) continue
          seen.add(key)
          list.push({ key, hsva: record.hsva })
          if (list.length >= 8) break
        }
        return list
      }, [snapshot.marks])

      if (typeof sessionId !== 'string' || sessionId === '') return null
      const mark = snapshot.marks[sessionId]
      const anchor = buttonRef.current?.getBoundingClientRect()
      return h(React.Fragment, null, [
        h('span', { key: 'control', ref: buttonRef, 'data-session-colors-control': '', style: { display: 'inline-flex', alignItems: 'center' } },
          iconButton({
            key: 'b',
            title: mark === undefined ? t('add') : t('change'),
            onClick: () => setOpen(true),
            children: mark === undefined ? h(PaletteIcon) : h('span', { key: 'sw', style: swatchStyle(mark.hsva, 14) }),
          })),
        open && anchor !== undefined
          ? h(PickerPanel, {
            key: 'panel',
            colors: snapshot.palette,
            recents,
            status: snapshot.status,
            error: snapshot.error,
            start: mark?.hsva ?? parseHex(snapshot.palette[0], 1) ?? [210, 0.8, 0.9, 1],
            anchor,
            onChange: (hsva) => store.set(sessionId, hsva),
            onClear: () => { store.clear(sessionId); setOpen(false) },
            onClose: closePicker,
            t,
          })
          : null,
      ])
    }
    //#endregion

    //#region sidebar layer
    /**
     * Paint one bar (or dot) per marked sidebar row.
     *
     * The layer is a fixed box clipped to the sidebar's scroll container. Bars are positioned from
     * the row rects on every measurement, and a scroll event from anywhere inside the container
     * (captured at the document, because scroll does not bubble and the real scroller may be nested)
     * schedules a re-measure on the next frame. Re-measuring cannot drift, and at this list size it
     * is cheap; the previous single-transform optimisation silently assumed the port itself scrolled.
     */
    function ChipsLayer(props) {
      const { store, t } = props
      const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
      const [layout, setLayout] = React.useState({ box: null, items: [], level: 1 })
      const kickRef = React.useRef(() => {})

      React.useEffect(() => {
        let settleTimers = []
        let frame = 0
        let observed = null
        let mutationObserver
        let resizeObserver

        /** The sidebar's scroll container, when it is present and wide enough to show rows. */
        function scrollport() {
          const port = document.querySelector('[data-sidebar-scrollport]')
          return port !== null && port.hasAttribute('data-sidebar-scrollport') ? port : null
        }

        function measure() {
          const port = scrollport()
          if (port === null || port.clientHeight === 0) {
            setLayout((prev) => (prev.box === null ? prev : { box: null, items: [], level: 1 }))
            return
          }
          const box = port.getBoundingClientRect()
          const state = store.getSnapshot()
          const dot = state.chipStyle === 'dot'
          const items = []
          for (const row of port.querySelectorAll('[data-row-key^="session:"]')) {
            const id = (row.getAttribute('data-row-key') ?? '').slice('session:'.length)
            const mark = state.marks[id]
            if (mark === undefined) continue
            const rect = row.getBoundingClientRect()
            if (rect.height <= 0) continue
            items.push({
              id,
              left: rect.left - box.left,
              top: rect.top - box.top,
              height: rect.height,
              color: cssOf(mark.hsva),
              dot,
            })
          }
          const level = stackLevelOf(port)
          setLayout((prev) => {
            const same = prev.box !== null
              && prev.box.left === box.left && prev.box.top === box.top
              && prev.box.width === box.width && prev.box.height === box.height
              && prev.level === level
              && prev.items.length === items.length
              && prev.items.every((item, index) => item.id === items[index].id
                && item.left === items[index].left
                && item.top === items[index].top && item.height === items[index].height
                && item.color === items[index].color && item.dot === items[index].dot)
            if (same) return prev
            return { box: { left: box.left, top: box.top, width: box.width, height: box.height }, items, level }
          })
        }

        function scheduleFrame() {
          if (frame !== 0) return
          frame = requestAnimationFrame(() => {
            frame = 0
            measure()
          })
        }

        function kick() {
          scheduleFrame()
          for (const timer of settleTimers) clearTimeout(timer)
          // A drawer, a drag or a collapse animates over a few hundred milliseconds.
          settleTimers = [
            setTimeout(scheduleFrame, 60),
            setTimeout(scheduleFrame, 200),
            setTimeout(scheduleFrame, 480),
          ]
        }
        kickRef.current = kick

        /**
         * Scroll events do not bubble, and the element that actually scrolls may be nested inside
         * the port (`dsh-better-sidebar` nests one), so listen in the capture phase at the document
         * and react only to events that came from the port or something inside it. Each frame
         * re-measures the row rects instead of guessing which element holds the offset; at this
         * list size that is cheap and it cannot drift.
         */
        function onScroll(event) {
          const port = scrollport()
          if (port === null) return
          const target = event.target
          if (!(target instanceof Element)) return
          if (target !== port && !port.contains(target)) return
          scheduleFrame()
        }

        function detachPort() {
          document.removeEventListener('scroll', onScroll, true)
          mutationObserver?.disconnect()
          resizeObserver?.disconnect()
          mutationObserver = undefined
          resizeObserver = undefined
          observed = null
        }

        /** Wire the observers to the current scroll container; false while it does not exist. */
        function attach() {
          const port = scrollport()
          if (port === null) return false
          if (port === observed) return true
          detachPort()
          document.addEventListener('scroll', onScroll, { capture: true, passive: true })
          mutationObserver = new MutationObserver(kick)
          mutationObserver.observe(port, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-row-key'] })
          resizeObserver = new ResizeObserver(kick)
          resizeObserver.observe(port)
          observed = port
          return true
        }

        function sync() {
          if (attach()) kick()
        }

        window.addEventListener('resize', kick)
        // The sidebar can collapse (its scrollport loses the marker) and expand again; a one-second
        // check is cheaper than observing the whole application body for a rare transition.
        const retry = setInterval(() => {
          if (observed === null || !observed.isConnected) sync()
        }, 1000)
        sync()

        return () => {
          clearInterval(retry)
          cancelAnimationFrame(frame)
          for (const timer of settleTimers) clearTimeout(timer)
          window.removeEventListener('resize', kick)
          detachPort()
        }
      }, [store])

      // Re-measure whenever the marks themselves change (a colour appears or is cleared).
      React.useEffect(() => {
        kickRef.current()
      }, [snapshot.marks, snapshot.chipStyle])

      const { box, items, level } = layout
      if (box === null || items.length === 0) return null

      const layer = h('div', {
        'data-session-colors-layer': '',
        'aria-hidden': 'true',
        style: {
          position: 'fixed',
          left: `${box.left}px`,
          top: `${box.top}px`,
          width: `${box.width}px`,
          height: `${box.height}px`,
          overflow: 'hidden',
          pointerEvents: 'none',
          zIndex: level,
        },
      }, items.map((item) => h('span', {
        key: item.id,
        'data-session-color-for': item.id,
        style: item.dot
          ? { position: 'absolute', left: '6px', top: `${item.top + item.height / 2 - DOT_SIZE / 2}px`, width: `${DOT_SIZE}px`, height: `${DOT_SIZE}px`, borderRadius: '50%', background: item.color }
          : { position: 'absolute', left: `${item.left}px`, top: `${item.top}px`, width: `${BAR_WIDTH}px`, height: `${item.height}px`, background: item.color, borderRadius: '0 2px 2px 0' },
      })))

      if (createPortal === undefined) return layer
      return createPortal(layer, document.body)
    }
    //#endregion

    /** Locale dictionaries; one language is enough for a profile-owned build. */
    const en = T

    /** Required Client services; both seats are reached through `slots.inject`. */
    exports.inject = ['slots', 'locale']

    /**
     * Register the two surfaces once their slot declarations exist.
     * @param {*} ctx client root context.
     */
    exports.apply = function apply(ctx) {
      try {
        const t = (key) => {
          try {
            const value = ctx.locale.bind(NS)(key)
            return typeof value === 'string' && value !== '' ? value : T[key] ?? key
          } catch {
            return T[key] ?? key
          }
        }
        ctx.effect(() => ctx.locale.register(NS, { en }), 'dsh-session-colors: locale')

        const store = createStore()
        ctx.effect(() => {
          store.start()
          return () => store.stop()
        }, 'dsh-session-colors: marks route')

        const strict = typeof window !== 'undefined' && window.__DSH_SESSION_COLORS_STRICT__ === true
        const seat = (slot, id, order, render) => {
          let fired = false
          try {
            ctx.slots.inject(slot, () => {
              fired = true
              return ctx.slots.register({ name: slot, id, order, locale: NS }, render)
            })
          } catch (error) {
            // A seat must never fail silently: log it always, and fail loudly in a test build.
            try { console.error('[dsh-session-colors] seat ' + slot + ' failed to register', error) } catch {}
            if (strict) throw error
          }
          if (strict) {
            setTimeout(() => {
              if (!fired) console.error('[dsh-session-colors] seat ' + slot + ' never opened; this build does not render it')
            }, 6000)
          }
        }
        // The composer dock is a per-session seat; it renders only in the `composer` variant (a
        // conversation with messages), so a hero/variant-absent page shows no control. The header
        // utilities seat is declared in this release's contract but never rendered.
        seat('conversation.composer.dock', 'session-color', 20, (props) => h(ColorControl, { ...props, store, t }))
        seat('shell.overlay', 'session-color-marks', 100, (props) => h(ChipsLayer, { ...props, store, t }))
      } catch {
        // Never block boot.
      }
    }

    // Exported for the unit tests: colour maths and the store are the parts worth pinning down.
    exports.__internals = {
      normalizeHsva,
      hsvToRgb,
      rgbToHsv,
      cssOf,
      toHex,
      toHex8,
      parseHex,
      rgbaOf,
      createStore,
      ROUTE,
      DEFAULT_PALETTE,
      BAR_WIDTH,
      DOT_SIZE,
    }
    return module.exports
  },
})

/**
 * Load the hand-authored browser bundle in Node so its exported internals can be tested.
 * The bundle registers itself on `window.__ModuleLoader__`; components are never rendered here,
 * so the React stand-in only has to exist.
 * @returns the plugin object the loader materialised.
 */
export async function loadClientPlugin() {
  let entry
  globalThis.window = { __ModuleLoader__: { load: (value) => { entry = value } } }
  await import(new URL('../src/client.js', import.meta.url).href)
  if (entry === undefined) throw new Error('the client bundle did not register with the module loader')
  const react = {
    createElement: () => null,
    Fragment: Symbol('Fragment'),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    useSyncExternalStore: () => null,
  }
  const plugin = entry.factory((id) => {
    if (id === 'react') return react
    if (id === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`unexpected module request: ${id}`)
  })
  return { plugin, entry }
}

/** Resolve after `ms`. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

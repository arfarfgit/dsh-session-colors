# Session colours

Per-session colour marks for DeepSeek Harness: a colour bar on the session's sidebar row and a
picker in the composer dock. Marks are stored on the Host, so they survive a restart.

![Sidebar colour bars](https://cdn.jsdelivr.net/npm/@npmghost/dsh-session-colors@0.1.1/screenshot.png)

Built for `@deepseek-ai/dsh-desktop-runtime` **0.2.2-rc.3**, and compatible
with **0.3.0-rc.x** (verified on 0.3.0-rc.3). The `engines.dsh` range is `>=0.2.2-rc.2 <0.3.0-0 ||
>=0.3.0-rc.2 <0.4.0`. On 0.3.0 the Host's `connection.requestRejection()` is gone and
`connection.admit()` reads a separate `connection.authentication` service; the route-owning fiber
declares that service only when `ctx.get('connection.authentication')` finds it, so 0.2.2-rc.3
(Cordis 4.1, self-contained connection) keeps loading the same package.

## Install

From a checkout, install the directory into the profile (creates the dependency and the bundle
entry, exactly as Plugin Manager's **Add plugin** does):

```sh
dsh plugin --profile <name> add <absolute path to this directory>
```

The plugin inserts one row, `dsh-session-colors`. Give it a data directory in the profile's
`cordis.patch.yml` — without one the marks live only for the life of the process (one warning says
so at boot):

```yaml
- id: dsh-session-colors
  config:
    dataDir: <profile>/data/dsh-session-colors
```

Restart the Host so the Client loads the bundle. Replace the third-party
`@idoall/dsh-session-colors` first: two plugins would each paint the same rows.

`dsh plugin add <directory>` **copies** the package into the profile, so a source edit does not
reach the page until the dependency is removed and added again. A `link:` dependency (the plugin
manager path, `link:<path to this checkout>`) is a junction instead: source edits reach the
Host on the next restart with no reinstall.

### Configuration

| Key | Type | Default | Meaning |
|---|---|---|---|
| `dataDir` | absolute path string | none | Directory for `marks.json`. Absent: memory only. |
| `palette` | array of `#rrggbb` | 12 theme colours | Colours offered by the picker. |
| `chipStyle` | `bar` \| `dot` | `bar` | Sidebar mark shape. |

Invalid palette entries are dropped; an empty result falls back to the defaults.

## What is stored

One JSON document, `<dataDir>/marks.json`:

```json
{
  "version": 1,
  "marks": [
    { "sessionId": "…", "hsva": [210, 0.7, 0.8, 0.6], "updatedAt": "2026-12-13T22:00:00.000Z" }
  ]
}
```

- One record per session, keyed by session id. Nothing else is stored — no titles, no message text.
- Colours are **HSVA**; alpha round-trips exactly. Hex and RGBA are display views only.
- Every field is validated on read; a malformed record is discarded instead of failing the load.
- The document is bounded at 1 MB: a change that would grow it past that is refused and the file is
  left untouched.
- Writes are atomic: a temporary file is written and renamed, so a Host killed mid-write leaves the
  previous document intact.

## Host route

`GET | POST | PUT | DELETE /plugins/dsh-session-colors/marks`

- `GET` returns `{ marks, palette, chipStyle, storage }`.
- `POST`/`PUT` with `{ sessionId, hsva: [h,s,v,a] }` sets a mark.
- `DELETE ?sessionId=…` clears one.
- Every request passes the Host's credential fence (`connection.requestRejection`) first: a request
  without the browser credential — or with a foreign Origin — is answered `401`/`403` and never
  reads or writes a mark. A non-loopback peer is refused as well.
- No outbound network of any kind.

## Where it draws

- **Sidebar.** A 3–4 px bar (or a dot) on the left edge of each marked row, painted on a
  click-through layer clipped to the sidebar's scroll container. rc.3 declares per-row slots only in
  its type contract and never renders them, so the layer locates rows by the identity the sidebar
  itself writes (`data-row-key="session:<id>"`). Every step is guarded: an unreadable row is skipped
  and the layer never accepts pointer events.
- **Composer dock.** The control sits in `conversation.composer.dock`, the per-session seat under
  the composer: a palette icon when the session is unmarked, the current swatch when it is marked.
  It opens the picker (saturation/value field, hue and alpha sliders, hex, RGBA, palette swatches,
  recently used, Clear).
  This release renders that slot **only in the `composer` variant** — a conversation that already
  has at least one message. A front page or a brand-new chat is the `hero` variant: the dock
  container is in the DOM but the slot inside never renders, so the control is legitimately absent
  there. Mark colours from the sidebar bar, or open an existing conversation to pick one.

If the route cannot be reached the picker says so in one line and the page keeps working with the
marks it has.

## Tests

```sh
npm install
npm test                                                  # 46 unit tests (node --test)
node tests/accept-host.mjs --cli <cli.js> --node <node.exe> --home <DSH_HOME> --profile <name>
node tests/accept-ui.mjs   --cli <cli.js> --node <node.exe> --home <DSH_HOME> --profile <name> --edge <msedge.exe>
```

The acceptance scripts boot their own Host against a throwaway `DSH_HOME`; delete that home when
done. See the delivery report for the exact pass/partial status of the seven acceptance criteria.

## Limitations of this build

- The control lives in the composer dock and therefore only appears in a conversation that already
  has messages. A front page or a new chat shows no control by design of the seat it occupies.
- Marks changed outside the open page (another tab, another device) appear after a reload; the page
  loads the marks once and refreshes them after its own writes. No cross-page sync in v1.
- Scroll tracking is verified at 8 marked rows across three wheel steps, with and without
  `dsh-better-sidebar`, and in the mobile drawer. A 50-row stress run is still unmeasured; the layer
  re-measures a handful of row rects per scroll frame, so it is not a per-frame React cost, but that
  has not been measured at 50 rows.
- The sidebar layer depends on the `data-row-key="session:<id>"` identity. A future DSH change can
  at worst stop the marks from appearing; it cannot break the list.

# Changelog

## 0.1.1

DSH 0.3.0 compatibility.

- The marks route's credential fence now supports both host generations: `connection.requestRejection(req)`
  is used when present (0.2.x), otherwise `connection.admit(req)` with its `{ rejection }` result is
  used (0.3.0, where `requestRejection` was removed). A missing, throwing, or rejecting connection
  service still answers 403 (or the rejection status), never 200.
- The route-owning fiber adds `connection.authentication` to its dynamic inject list only when
  `ctx.get('connection.authentication')` finds it. Cordis 4.x inject entries are all required, so
  this keeps the plugin active on 0.2.2-rc.3 (self-contained connection) while giving 0.3.0's
  `connection.admit()` the dependency it reads.
- The route declares `auth: 'required'` for hosts that enforce route policy at the Web server; the
  explicit fence remains as the in-handler check on 0.2.x.
- `engines.dsh` and the `@deepseek-ai/dsh-client-ui-conversation` peer now cover
  `>=0.2.2-rc.2 <0.3.0-0 || >=0.3.0-rc.2 <0.4.0`.
- The README shows the sidebar colour bars through `screenshot.png`, shipped in the package and
  referenced by an absolute jsDelivr URL.
- Verified on 0.2.2-rc.3 and 0.3.0-rc.3.

## 0.1.0

First release.

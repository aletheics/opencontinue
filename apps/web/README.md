# @opencontinue/web

**Why:** M5 needs a second client that watches the same durable session over
the same HTTP/SSE contract.

**Owns:** the minimal browser client: token gate, session list, live transcript,
connection state, and a pure event-to-view reducer. It does not own sessions,
runs, permissions, or provider logic.

**Public surface:** a Vite application only; do not import this package.

**Allowed imports:** `@opencontinue/client`, `@opencontinue/protocol`, React.
It must not import `core`, `runtime`, `server`, `tools`, `providers`, or `tui`.

**Run:**

```bash
opencontinue serve          # copy the printed auth token
npm run dev:web             # http://127.0.0.1:5173
```

The Vite dev server proxies `/health` and `/v1` to
`OPENCONTINUE_SERVER_URL` (default `http://127.0.0.1:8787`), so the browser
stays same-origin and keeps the `Authorization: Bearer` header.

**Web 1 scope:** read-only viewer. It subscribes from `-1`, so initial history
and reconnect replay both arrive as durable events. Sending messages,
permission decisions, `@file`, and rich markdown belong to Web 2.

**Tests:** `src/timeline.test.ts` covers the pure reducer; transport replay and
reconnect are covered by `packages/client`.

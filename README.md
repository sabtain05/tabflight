# tabflight

Zero-dependency, ~2 KB cross-tab singleflight engine for browsers, inspired by Go's `golang.org/x/sync/singleflight`.

When a user has 3 to 10 tabs open and their short-lived JWT expires, every tab fires `POST /auth/refresh` at the same millisecond. Modern rotating refresh token providers (Auth0, Supabase, Clerk, NextAuth, custom JWT rotation) treat the second request with the already-rotated token as a token-reuse attack, revoke the entire token family, and log the user out across every tab.

`tabflight` guarantees an async function executes in **only one browser tab at a time** while every other tab awaits and receives the exact same resolved value or error.

## Features

- **Atomic Leader Election (`navigator.locks`)**: Acquires an origin-scoped Web Lock so only one tab executes, even when 10 tabs fire in the same millisecond.
- **Instant Fan-Out (`BroadcastChannel`)**: Broadcasts the resolved value or serialized error to every waiting follower tab immediately.
- **Double-Check `ttlMs` Window**: Eliminates the late-waking tab and newly-opened tab race via synchronized in-memory and `localStorage` caching.
- **Zero-TTL Race Guard**: Prevents duplicate execution even when `ttlMs` is `0` and Web Lock handoff races ahead of `BroadcastChannel` delivery.
- **Crash & Closed-Tab Failover**: If the leader tab crashes or is closed mid-request, the browser releases the Web Lock and the next queued tab seamlessly takes over.
- **Per-Caller Cancellation & Hung-Leader Timeouts**: Supports per-caller `AbortSignal` without cancelling sibling tabs, plus `timeoutMs` with automatic leader abort.
- **Graceful SSR / Legacy Fallback**: Degrades cleanly to in-memory singleflight deduplication in Node.js, Next.js SSR, Edge runtimes, non-HTTPS origins, and restricted private-browsing storage.
- **Dual ESM / CJS + Full TypeScript Types**: Ships `.mjs`, `.cjs`, `.d.ts`, and `.d.cts` with zero runtime dependencies.

## Install

```bash
npm install tabflight
```

## Quick Start

```ts
import { crossTabFlight } from "tabflight";

const tokens = await crossTabFlight(
  "auth:refresh",
  async ({ signal }) => {
    const res = await fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "include",
      signal
    });
    if (!res.ok) {
      throw new Error(`Refresh failed with ${res.status}`);
    }
    return res.json();
  },
  { ttlMs: 3000, timeoutMs: 10000 }
);
```

## Usage Recipes

### Fetch / Axios 401 Interceptor

```ts
import { crossTabFlight, invalidateFlight } from "tabflight";

export async function refreshSession() {
  return crossTabFlight(
    "auth:refresh",
    async ({ signal }) => {
      const res = await fetch("/api/auth/refresh", { method: "POST", signal });
      if (!res.ok) throw new Error("Session expired");
      return res.json();
    },
    { ttlMs: 3000 }
  );
}

export function onLogout() {
  invalidateFlight("auth:refresh");
}
```

### Cross-Tab Notification Polling

```ts
import { crossTabFlight } from "tabflight";

setInterval(async () => {
  const notifications = await crossTabFlight(
    "poll:notifications",
    async () => {
      const res = await fetch("/api/notifications");
      return res.json();
    },
    { ttlMs: 5000 }
  );
  renderBadge(notifications.unread);
}, 15000);
```

### Custom Namespaced Instance

```ts
import { createTabFlight } from "tabflight";

const authFlight = createTabFlight({
  namespace: "myapp-auth",
  ttlMs: 3000,
  timeoutMs: 10000,
  persist: true
});

const session = await authFlight.run("refresh", () => fetchSession());
authFlight.invalidate("refresh");
authFlight.clear();
authFlight.destroy();
```

## API Reference

### `crossTabFlight<T>(key, fn, options?)`

Runs `fn(context)` with cross-tab singleflight coordination on the default shared instance.

| Parameter | Type | Description |
| --- | --- | --- |
| `key` | `string` | Origin-scoped flight key (e.g. `"auth:refresh"`). |
| `fn` | `(ctx: FlightContext) => Promise<T> \| T` | Async or sync work executed only by the elected leader tab. |
| `options` | `FlightOptions` | Optional execution overrides. |

### `FlightOptions`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `ttlMs` | `number` | `0` | Double-check cache window in milliseconds after completion. |
| `timeoutMs` | `number` | `undefined` | Rejects with `FlightTimeoutError` and aborts the leader signal if exceeded. |
| `signal` | `AbortSignal` | `undefined` | Cancels only the calling waiter with `FlightAbortError` without aborting other tabs. |
| `force` | `boolean` | `false` | Bypasses cached values and starts a fresh execution. |
| `persist` | `boolean` | `true` | Persists short-lived completion envelopes in `localStorage` to protect newly opened tabs and lock-vs-broadcast races. |

### `FlightContext`

Passed to `fn`:

- `key: string` — The active flight key.
- `tabId: string` — Unique identifier for the current tab instance.
- `signal: AbortSignal` — Aborted automatically when `timeoutMs` expires.

### `createTabFlight(config?)`

Creates an isolated `TabFlightInstance` with methods `run`, `invalidate`, `clear`, and `destroy`, plus `tabId`. Accepts `namespace`, `ttlMs`, `timeoutMs`, `persist`, and injectable `locks`, `BroadcastChannel`, `storage`, and `now` adapters for deterministic testing.

### `invalidateFlight(key)` & `clearFlights()`

Evict one key or all keys across the current tab, `localStorage`, and all open peer tabs via `BroadcastChannel`.

### Errors

- `FlightTimeoutError` (`code: "TABFLIGHT_TIMEOUT"`, `key`, `timeoutMs`)
- `FlightAbortError` (`name: "AbortError"`, `code: "TABFLIGHT_ABORTED"`, `key`, `cause`)

## Environment Compatibility

| Environment | Behavior |
| --- | --- |
| Modern Browsers (HTTPS / `localhost`) | Full cross-tab coordination via Web Locks + `BroadcastChannel` + `localStorage` double-check |
| Private Browsing / Sandboxed Iframes | Automatically degrades if `localStorage` throws `SecurityError` or `QuotaExceededError` |
| Non-HTTPS Origins / Legacy Browsers | Graceful fallback to in-tab singleflight deduplication + TTL cache |
| Node.js / Next.js SSR / Edge Runtimes | Safe in-memory singleflight deduplication with zero leaked handles |

## License

MIT 

---

<strong>A Sabtain Ali production</strong>

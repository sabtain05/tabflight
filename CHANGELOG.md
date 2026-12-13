# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-12

### Added

- Core `crossTabFlight` 1-line API and configurable `createTabFlight` factory with zero runtime dependencies.
- Origin-scoped atomic leader election using the Web Locks API (`navigator.locks`).
- Instant cross-tab result and structured error fan-out via `BroadcastChannel`.
- Double-check `ttlMs` cache window backed by in-memory state and resilient `localStorage` persistence for late-waking and newly opened tabs.
- Zero-TTL lock-vs-broadcast race guard preventing duplicate execution when lock handoff precedes broadcast delivery.
- Automatic leader crash and closed-tab failover via kernel-managed Web Lock release.
- Per-caller `AbortSignal` cancellation (`FlightAbortError`) and hung-leader `timeoutMs` protection (`FlightTimeoutError`).
- Cross-tab `invalidateFlight` and `clearFlights` cache eviction.
- Graceful in-memory fallback for SSR, Node.js, Edge runtimes, non-HTTPS contexts, and restricted storage environments.
- Dual ESM (`dist/index.mjs`) and CommonJS (`dist/index.cjs`) bundles with TypeScript declarations (`dist/index.d.ts`, `dist/index.d.cts`).
- Comprehensive 13-test multi-tab concurrency and failover suite using `node:test`.

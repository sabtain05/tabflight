import { FlightAbortError, FlightTimeoutError } from "./errors.js";
import { deserializeError, serializeError } from "./serialize.js";
import {
  clearStorageNamespace,
  readStorageRecord,
  removeStorageRecord,
  writeStorageRecord
} from "./storage.js";
import type {
  BroadcastChannelConstructorLike,
  BroadcastChannelLike,
  BroadcastMessageEventLike,
  CacheEntry,
  FlightChannelMessage,
  FlightContext,
  FlightOptions,
  LockManagerLike,
  LockRequestOptionsLike,
  StorageLike,
  TabFlightConfig,
  TabFlightInstance
} from "./types.js";

const RACE_WINDOW_MS = 150;

interface PendingWaiter {
  startedAt: number;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

function generateId(): string {
  const g = globalThis as typeof globalThis & { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) return g.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function raceWithSignal<T>(key: string, promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new FlightAbortError(key, signal.reason));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new FlightAbortError(key, signal.reason));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      }
    );
  });
}

export function createTabFlight(config: TabFlightConfig = {}): TabFlightInstance {
  const g = globalThis as typeof globalThis & {
    navigator?: { locks?: LockManagerLike };
    BroadcastChannel?: BroadcastChannelConstructorLike;
    localStorage?: StorageLike;
  };
  const namespace = config.namespace || "tabflight";
  const defaultTtlMs = config.ttlMs ?? 0;
  const defaultTimeoutMs = config.timeoutMs;
  const defaultPersist = config.persist ?? true;
  const now = config.now ?? (() => Date.now());
  const tabId = generateId();
  const storagePrefix = `${namespace}:c:`;
  const lockPrefix = `${namespace}:l:`;

  const locks: LockManagerLike | null =
    config.locks !== undefined
      ? config.locks
      : typeof g.navigator?.locks?.request === "function"
        ? g.navigator.locks
        : null;

  const BroadcastChannelCtor: BroadcastChannelConstructorLike | null =
    config.BroadcastChannel !== undefined
      ? config.BroadcastChannel
      : locks && typeof g.BroadcastChannel === "function"
        ? g.BroadcastChannel
        : null;

  let storage: StorageLike | null = null;
  if (config.storage !== undefined) {
    storage = config.storage;
  } else {
    try {
      storage = typeof g.localStorage?.getItem === "function" ? g.localStorage : null;
    } catch {
      storage = null;
    }
  }

  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<unknown>>();
  const waiters = new Map<string, Set<PendingWaiter>>();
  let channel: BroadcastChannelLike | null = null;
  let destroyed = false;

  const skey = (key: string) => `${storagePrefix}${key}`;

  function ensureChannel(): BroadcastChannelLike | null {
    if (destroyed || !BroadcastChannelCtor) return null;
    if (!channel) {
      try {
        channel = new BroadcastChannelCtor(namespace);
        channel.onmessage = onMessage;
      } catch {
        channel = null;
      }
    }
    return channel;
  }

  function broadcast(msg: FlightChannelMessage): void {
    const ch = ensureChannel();
    if (!ch) return;
    try {
      ch.postMessage(msg);
    } catch {}
  }

  function setCache(key: string, value: unknown, completedAt: number, ttlMs: number): void {
    if (ttlMs <= 0) return;
    ensureChannel();
    cache.set(key, { value, completedAt, ttlMs });
  }

  function getCache(key: string, ttlMs: number): CacheEntry | null {
    if (ttlMs <= 0) return null;
    const e = cache.get(key);
    if (!e) return null;
    const limit = e.ttlMs > 0 ? Math.min(ttlMs, e.ttlMs) : ttlMs;
    if (now() - e.completedAt < limit) return e;
    cache.delete(key);
    return null;
  }

  function onMessage(event: BroadcastMessageEventLike): void {
    const msg = event.data as FlightChannelMessage | null | undefined;
    if (!msg || typeof msg !== "object" || msg.s === tabId) return;
    if (msg.t === "r") {
      if (msg.ttl > 0) setCache(msg.k, msg.v, msg.c, msg.ttl);
      const set = waiters.get(msg.k);
      if (set) for (const w of Array.from(set)) w.resolve(msg.v);
    } else if (msg.t === "e") {
      const err = deserializeError(msg.e);
      const set = waiters.get(msg.k);
      if (set) for (const w of Array.from(set)) w.reject(err);
    } else if (msg.t === "i") {
      cache.delete(msg.k);
    } else if (msg.t === "x") {
      cache.clear();
    }
  }

  function execTimed<T>(
    key: string,
    fn: (context: FlightContext) => Promise<T> | T,
    timeoutMs: number | undefined
  ): Promise<T> {
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    const signal = ac ? ac.signal : ({ aborted: false, reason: undefined } as AbortSignal);
    const work = Promise.resolve().then(() => fn({ key, tabId, signal }));
    if (!timeoutMs || timeoutMs <= 0) return work;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new FlightTimeoutError(key, timeoutMs);
        if (ac && !ac.signal.aborted) ac.abort(err);
        reject(err);
      }, timeoutMs);
      work.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        }
      );
    });
  }

  async function runLeader<T>(
    key: string,
    fn: (context: FlightContext) => Promise<T> | T,
    ttlMs: number,
    timeoutMs: number | undefined,
    persist: boolean,
    fanOut: boolean
  ): Promise<T> {
    const f = generateId();
    try {
      const v = await execTimed(key, fn, timeoutMs);
      const c = now();
      if (ttlMs > 0) setCache(key, v, c, ttlMs);
      if (persist && (ttlMs > 0 || fanOut)) {
        writeStorageRecord(storage, skey(key), { s: 1, v, c, ttl: ttlMs });
      }
      if (fanOut) broadcast({ t: "r", k: key, f, v, c, ttl: ttlMs, s: tabId });
      return v;
    } catch (err) {
      const c = now();
      const e = serializeError(err);
      if (fanOut && persist) {
        writeStorageRecord(storage, skey(key), { s: 0, e, c, ttl: RACE_WINDOW_MS });
      }
      if (fanOut) broadcast({ t: "e", k: key, f, e, c, s: tabId });
      throw err;
    }
  }

  function runCrossTab<T>(
    key: string,
    fn: (context: FlightContext) => Promise<T> | T,
    ttlMs: number,
    timeoutMs: number | undefined,
    force: boolean,
    persist: boolean
  ): Promise<T> {
    if (!locks) return runLeader(key, fn, ttlMs, timeoutMs, persist, false);
    ensureChannel();
    const startedAt = now();
    const lockName = `${lockPrefix}${key}`;
    const lockAbort = typeof AbortController !== "undefined" ? new AbortController() : null;

    return new Promise<T>((resolveFlight, rejectFlight) => {
      let settled = false;
      let hasLock = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let set = waiters.get(key);
      if (!set) {
        set = new Set<PendingWaiter>();
        waiters.set(key, set);
      }

      const clearTimer = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };

      const dropWaiter = () => {
        set?.delete(waiter);
        if (set && set.size === 0) waiters.delete(key);
      };

      const finish = (ok: boolean, payload: unknown) => {
        if (settled) return;
        settled = true;
        clearTimer();
        dropWaiter();
        if (!hasLock && lockAbort && !lockAbort.signal.aborted) lockAbort.abort();
        if (ok) resolveFlight(payload as T);
        else rejectFlight(payload);
      };

      const waiter: PendingWaiter = {
        startedAt,
        resolve: (v) => finish(true, v),
        reject: (e) => finish(false, e)
      };
      set.add(waiter);

      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => finish(false, new FlightTimeoutError(key, timeoutMs)), timeoutMs);
      }

      const underLock = async (): Promise<void> => {
        hasLock = true;
        clearTimer();
        if (settled) return;
        dropWaiter();

        if (!force && ttlMs > 0) {
          const hit = getCache(key, ttlMs);
          if (hit) {
            finish(true, hit.value);
            return;
          }
        }

        if (!force && persist) {
          const rec = readStorageRecord(storage, skey(key));
          if (rec) {
            const age = now() - rec.c;
            if (rec.s === 1) {
              if (ttlMs > 0 && rec.ttl > 0 && age < Math.min(ttlMs, rec.ttl)) {
                setCache(key, rec.v, rec.c, rec.ttl);
                finish(true, rec.v);
                return;
              }
              if (startedAt <= rec.c && age >= 0 && age <= RACE_WINDOW_MS) {
                if (ttlMs > 0) setCache(key, rec.v, rec.c, ttlMs);
                finish(true, rec.v);
                return;
              }
            } else if (rec.s === 0 && startedAt <= rec.c && age >= 0 && age <= rec.ttl) {
              finish(false, deserializeError(rec.e));
              return;
            }
          }
        }

        const rem =
          timeoutMs && timeoutMs > 0 ? Math.max(1, timeoutMs - Math.max(0, now() - startedAt)) : undefined;
        try {
          finish(true, await runLeader(key, fn, ttlMs, rem, persist, true));
        } catch (err) {
          finish(false, err);
        }
      };

      const req = (useSignal: boolean): void => {
        const opts: LockRequestOptionsLike =
          useSignal && lockAbort ? { mode: "exclusive", signal: lockAbort.signal } : { mode: "exclusive" };
        const fallback = () =>
          runLeader(key, fn, ttlMs, timeoutMs, persist, false).then(
            (v) => finish(true, v),
            (e) => finish(false, e)
          );
        try {
          locks.request(lockName, opts, underLock).catch((err: unknown) => {
            if (settled) return;
            const n = err instanceof Error ? err.name : "";
            if (useSignal && (n === "TypeError" || n === "NotSupportedError")) req(false);
            else fallback();
          });
        } catch {
          if (settled) return;
          if (useSignal) req(false);
          else fallback();
        }
      };

      req(true);
    });
  }

  function run<T>(
    key: string,
    fn: (context: FlightContext) => Promise<T> | T,
    options: FlightOptions = {}
  ): Promise<T> {
    const ttlMs = options.ttlMs ?? defaultTtlMs;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const signal = options.signal;
    const force = options.force ?? false;
    const persist = options.persist ?? defaultPersist;

    if (signal?.aborted) return Promise.reject(new FlightAbortError(key, signal.reason));

    if (!force && ttlMs > 0) {
      const hit = getCache(key, ttlMs);
      if (hit) return Promise.resolve(hit.value as T);
      if (persist) {
        const rec = readStorageRecord(storage, skey(key));
        if (rec && rec.s === 1 && rec.ttl > 0 && now() - rec.c < Math.min(ttlMs, rec.ttl)) {
          setCache(key, rec.v, rec.c, rec.ttl);
          return Promise.resolve(rec.v as T);
        }
      }
    }

    if (!force) {
      const existing = inFlight.get(key) as Promise<T> | undefined;
      if (existing) return raceWithSignal(key, existing, signal);
    }

    const p = runCrossTab(key, fn, ttlMs, timeoutMs, force, persist);
    inFlight.set(key, p);
    const done = () => {
      if (inFlight.get(key) === p) inFlight.delete(key);
    };
    p.then(done, done);
    return raceWithSignal(key, p, signal);
  }

  function invalidate(key: string): void {
    cache.delete(key);
    removeStorageRecord(storage, skey(key));
    broadcast({ t: "i", k: key, s: tabId });
  }

  function clear(): void {
    cache.clear();
    clearStorageNamespace(storage, storagePrefix);
    broadcast({ t: "x", s: tabId });
  }

  function destroy(): void {
    destroyed = true;
    cache.clear();
    waiters.clear();
    if (channel) {
      try {
        channel.onmessage = null;
        channel.close();
      } catch {}
      channel = null;
    }
  }

  return { tabId, run, invalidate, clear, destroy };
}

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  createTabFlight,
  crossTabFlight,
  invalidateFlight,
  clearFlights,
  FlightTimeoutError,
  FlightAbortError
} from "../dist/index.mjs";

const require = createRequire(import.meta.url);
const cjs = require("../dist/index.cjs");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class MockLockManager {
  constructor() {
    this.queues = new Map();
    this.active = new Map();
  }

  request(name, optionsOrCb, maybeCb) {
    const hasOpts = typeof optionsOrCb === "object" && optionsOrCb !== null;
    const opts = hasOpts ? optionsOrCb : {};
    const cb = hasOpts ? maybeCb : optionsOrCb;
    const signal = opts.signal;

    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        const err = new Error("Lock request aborted");
        err.name = "AbortError";
        reject(err);
        return;
      }

      const entry = {
        cb,
        resolve,
        reject,
        signal,
        aborted: false,
        onAbort: null
      };

      if (signal) {
        entry.onAbort = () => {
          entry.aborted = true;
          const q = this.queues.get(name);
          if (q) {
            const idx = q.indexOf(entry);
            if (idx !== -1) {
              q.splice(idx, 1);
            }
          }
          const err = new Error("Lock request aborted");
          err.name = "AbortError";
          reject(err);
        };
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }

      let q = this.queues.get(name);
      if (!q) {
        q = [];
        this.queues.set(name, q);
      }
      q.push(entry);
      this._drain(name);
    });
  }

  simulateCrash(name) {
    const active = this.active.get(name);
    if (!active) {
      return;
    }
    this.active.delete(name);
    active.crashed = true;
    this._drain(name);
  }

  _drain(name) {
    if (this.active.has(name)) {
      return;
    }
    const q = this.queues.get(name);
    if (!q || q.length === 0) {
      return;
    }
    const next = q.shift();
    if (!next || next.aborted) {
      this._drain(name);
      return;
    }
    if (next.signal && next.onAbort) {
      next.signal.removeEventListener("abort", next.onAbort);
    }
    const state = { crashed: false };
    this.active.set(name, state);

    Promise.resolve()
      .then(() => next.cb())
      .then(
        (val) => {
          if (!state.crashed) {
            this.active.delete(name);
            next.resolve(val);
            this._drain(name);
          }
        },
        (err) => {
          if (!state.crashed) {
            this.active.delete(name);
            next.reject(err);
            this._drain(name);
          }
        }
      );
  }
}

function createMockBroadcastHub(delayMs = 0) {
  const channelsByName = new Map();

  return class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      let set = channelsByName.get(name);
      if (!set) {
        set = new Set();
        channelsByName.set(name, set);
      }
      set.add(this);
    }

    postMessage(data) {
      if (this.closed) {
        return;
      }
      const cloned = structuredClone(data);
      const peers = channelsByName.get(this.name);
      if (!peers) {
        return;
      }
      const deliver = () => {
        for (const peer of Array.from(peers)) {
          if (peer !== this && !peer.closed && typeof peer.onmessage === "function") {
            peer.onmessage({ data: structuredClone(cloned) });
          }
        }
      };
      if (delayMs > 0) {
        setTimeout(deliver, delayMs);
      } else {
        queueMicrotask(deliver);
      }
    }

    close() {
      this.closed = true;
      const set = channelsByName.get(this.name);
      if (set) {
        set.delete(this);
      }
    }
  };
}

class MockStorage {
  constructor(shouldThrow = false) {
    this.map = new Map();
    this.shouldThrow = shouldThrow;
  }

  get length() {
    return this.map.size;
  }

  key(index) {
    return Array.from(this.map.keys())[index] ?? null;
  }

  getItem(k) {
    if (this.shouldThrow) {
      throw new Error("SecurityError");
    }
    return this.map.has(k) ? this.map.get(k) : null;
  }

  setItem(k, v) {
    if (this.shouldThrow) {
      throw new Error("QuotaExceededError");
    }
    this.map.set(k, String(v));
  }

  removeItem(k) {
    if (this.shouldThrow) {
      throw new Error("SecurityError");
    }
    this.map.delete(k);
  }
}

function createBrowserEnv(options = {}) {
  const locks = new MockLockManager();
  const BroadcastChannel = createMockBroadcastHub(options.broadcastDelayMs ?? 0);
  const storage = new MockStorage(options.throwStorage ?? false);
  let currentTime = options.startTime ?? 10000;
  const now = () => currentTime;
  const advanceTime = (ms) => {
    currentTime += ms;
  };
  const createTab = (extra = {}) =>
    createTabFlight({
      namespace: options.namespace ?? "test-ns",
      locks,
      BroadcastChannel,
      storage,
      now,
      ...extra
    });
  return { locks, BroadcastChannel, storage, now, advanceTime, createTab };
}

test("10-tab simultaneous stampede executes leader exactly once and fans out identical result", async () => {
  const env = createBrowserEnv();
  const tabs = Array.from({ length: 10 }, () => env.createTab());
  let executions = 0;

  const results = await Promise.all(
    tabs.map((tab) =>
      tab.run(
        "auth:refresh",
        async () => {
          executions += 1;
          await sleep(25);
          return { accessToken: "jwt-v2", refreshToken: "rt-v2" };
        },
        { ttlMs: 3000 }
      )
    )
  );

  assert.equal(executions, 1);
  for (const res of results) {
    assert.deepEqual(res, { accessToken: "jwt-v2", refreshToken: "rt-v2" });
  }
  tabs.forEach((t) => t.destroy());
});

test("in-tab concurrent calls coalesce into a single execution", async () => {
  const env = createBrowserEnv();
  const tab = env.createTab();
  let executions = 0;

  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      tab.run("notifications:poll", async () => {
        executions += 1;
        await sleep(20);
        return { unread: 7 };
      })
    )
  );

  assert.equal(executions, 1);
  for (const res of results) {
    assert.deepEqual(res, { unread: 7 });
  }
  tab.destroy();
});

test("leader rejection fans out serialized error to waiting tabs without retry storm, then allows fresh retry", async () => {
  const env = createBrowserEnv();
  const tabA = env.createTab();
  const tabB = env.createTab();
  const tabC = env.createTab();
  let executions = 0;

  const failingFn = async () => {
    executions += 1;
    await sleep(20);
    const err = new Error("Refresh token revoked");
    err.name = "AuthError";
    err.code = "TOKEN_REVOKED";
    err.status = 401;
    err.retryable = false;
    throw err;
  };

  const settled = await Promise.allSettled([
    tabA.run("auth:refresh", failingFn),
    tabB.run("auth:refresh", failingFn),
    tabC.run("auth:refresh", failingFn)
  ]);

  assert.equal(executions, 1);
  for (const outcome of settled) {
    assert.equal(outcome.status, "rejected");
    assert.equal(outcome.reason.name, "AuthError");
    assert.equal(outcome.reason.message, "Refresh token revoked");
    assert.equal(outcome.reason.code, "TOKEN_REVOKED");
    assert.equal(outcome.reason.status, 401);
    assert.equal(outcome.reason.retryable, false);
  }

  env.advanceTime(5);
  const recovery = await tabB.run("auth:refresh", async () => {
    executions += 1;
    return { accessToken: "recovered" };
  });
  assert.equal(executions, 2);
  assert.deepEqual(recovery, { accessToken: "recovered" });

  tabA.destroy();
  tabB.destroy();
  tabC.destroy();
});

test("double-check ttlMs window prevents late-waking tabs and newly opened tabs from re-executing", async () => {
  const env = createBrowserEnv();
  const tabA = env.createTab();
  const tabB = env.createTab();
  let executions = 0;

  const first = await tabA.run(
    "auth:refresh",
    async () => {
      executions += 1;
      return { token: "fresh-1" };
    },
    { ttlMs: 3000 }
  );
  assert.deepEqual(first, { token: "fresh-1" });
  assert.equal(executions, 1);

  env.advanceTime(100);
  const fromTabB = await tabB.run(
    "auth:refresh",
    async () => {
      executions += 1;
      return { token: "should-not-run" };
    },
    { ttlMs: 3000 }
  );
  assert.deepEqual(fromTabB, { token: "fresh-1" });
  assert.equal(executions, 1);

  const newlyOpenedTab = env.createTab();
  env.advanceTime(500);
  const fromNewTab = await newlyOpenedTab.run(
    "auth:refresh",
    async () => {
      executions += 1;
      return { token: "should-not-run-2" };
    },
    { ttlMs: 3000 }
  );
  assert.deepEqual(fromNewTab, { token: "fresh-1" });
  assert.equal(executions, 1);

  env.advanceTime(3000);
  const afterExpiry = await newlyOpenedTab.run(
    "auth:refresh",
    async () => {
      executions += 1;
      return { token: "fresh-2" };
    },
    { ttlMs: 3000 }
  );
  assert.deepEqual(afterExpiry, { token: "fresh-2" });
  assert.equal(executions, 2);

  tabA.destroy();
  tabB.destroy();
  newlyOpenedTab.destroy();
});

test("zero-TTL stampede does not double-execute even when lock handoff beats BroadcastChannel", async () => {
  const env = createBrowserEnv({ broadcastDelayMs: 40 });
  const tabA = env.createTab();
  const tabB = env.createTab();
  let executions = 0;

  const [resA, resB] = await Promise.all([
    tabA.run(
      "zero-ttl-key",
      async () => {
        executions += 1;
        await sleep(15);
        return { ok: true, seq: executions };
      },
      { ttlMs: 0 }
    ),
    tabB.run(
      "zero-ttl-key",
      async () => {
        executions += 1;
        await sleep(15);
        return { ok: true, seq: executions };
      },
      { ttlMs: 0 }
    )
  ]);

  assert.equal(executions, 1);
  assert.deepEqual(resA, { ok: true, seq: 1 });
  assert.deepEqual(resB, { ok: true, seq: 1 });

  tabA.destroy();
  tabB.destroy();
});

test("leader crash or closed tab automatically hands off execution to waiting follower tab", async () => {
  const env = createBrowserEnv();
  const tabA = env.createTab();
  const tabB = env.createTab();
  const tabC = env.createTab();
  let tabAStarted = false;
  let tabBExecuted = false;

  const pA = tabA.run("auth:crash-test", async () => {
    tabAStarted = true;
    await new Promise(() => {});
  });

  await sleep(10);
  assert.equal(tabAStarted, true);

  const pB = tabB.run("auth:crash-test", async () => {
    tabBExecuted = true;
    await sleep(15);
    return { token: "failover-token" };
  });

  const pC = tabC.run("auth:crash-test", async () => {
    return { token: "unexpected" };
  });

  await sleep(10);
  env.locks.simulateCrash("test-ns:l:auth:crash-test");

  const [resB, resC] = await Promise.all([pB, pC]);
  assert.equal(tabBExecuted, true);
  assert.deepEqual(resB, { token: "failover-token" });
  assert.deepEqual(resC, { token: "failover-token" });

  tabA.destroy();
  tabB.destroy();
  tabC.destroy();
  void pA;
});

test("per-caller AbortSignal rejects only the aborted caller without cancelling other tabs", async () => {
  const env = createBrowserEnv();
  const tabA = env.createTab();
  const tabB = env.createTab();
  const ac = new AbortController();

  const pA = tabA.run("abort:test", async () => {
    await sleep(40);
    return { done: true };
  });

  const pB = tabB.run(
    "abort:test",
    async () => ({ done: false }),
    { signal: ac.signal }
  );

  await sleep(10);
  ac.abort(new Error("User navigated away"));

  await assert.rejects(pB, (err) => {
    assert.ok(err instanceof FlightAbortError);
    assert.equal(err.code, "TABFLIGHT_ABORTED");
    assert.equal(err.message, "User navigated away");
    return true;
  });

  const resA = await pA;
  assert.deepEqual(resA, { done: true });

  tabA.destroy();
  tabB.destroy();
});

test("timeoutMs aborts hung leader signal and rejects with FlightTimeoutError", async () => {
  const env = createBrowserEnv();
  const tabA = env.createTab();
  let signalAborted = false;

  await assert.rejects(
    tabA.run(
      "hang:key",
      ({ signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => {
            signalAborted = true;
            reject(signal.reason);
          });
        }),
      { timeoutMs: 30 }
    ),
    (err) => {
      assert.ok(err instanceof FlightTimeoutError);
      assert.equal(err.code, "TABFLIGHT_TIMEOUT");
      assert.equal(err.key, "hang:key");
      assert.equal(err.timeoutMs, 30);
      return true;
    }
  );

  assert.equal(signalAborted, true);
  tabA.destroy();
});

test("SSR and non-HTTPS fallback deduplicates in memory without Web Locks or BroadcastChannel", async () => {
  let executions = 0;
  const ssrFlight = createTabFlight({
    locks: null,
    BroadcastChannel: null,
    storage: null
  });

  const results = await Promise.all([
    ssrFlight.run(
      "ssr:key",
      async () => {
        executions += 1;
        await sleep(20);
        return { env: "ssr" };
      },
      { ttlMs: 1000 }
    ),
    ssrFlight.run(
      "ssr:key",
      async () => {
        executions += 1;
        return { env: "dup" };
      },
      { ttlMs: 1000 }
    )
  ]);

  assert.equal(executions, 1);
  assert.deepEqual(results, [{ env: "ssr" }, { env: "ssr" }]);

  const cached = await ssrFlight.run(
    "ssr:key",
    async () => {
      executions += 1;
      return { env: "new" };
    },
    { ttlMs: 1000 }
  );
  assert.equal(executions, 1);
  assert.deepEqual(cached, { env: "ssr" });

  ssrFlight.destroy();
});

test("resilient when localStorage throws SecurityError or QuotaExceededError", async () => {
  const env = createBrowserEnv({ throwStorage: true });
  const tabA = env.createTab();
  const tabB = env.createTab();
  let executions = 0;

  const [a, b] = await Promise.all([
    tabA.run(
      "private-mode",
      async () => {
        executions += 1;
        await sleep(20);
        return "ok-in-private-mode";
      },
      { ttlMs: 2000 }
    ),
    tabB.run(
      "private-mode",
      async () => {
        executions += 1;
        return "dup";
      },
      { ttlMs: 2000 }
    )
  ]);

  assert.equal(executions, 1);
  assert.equal(a, "ok-in-private-mode");
  assert.equal(b, "ok-in-private-mode");

  tabA.destroy();
  tabB.destroy();
});

test("invalidate and clear evict cache across all open tabs", async () => {
  const env = createBrowserEnv();
  const tabA = env.createTab();
  const tabB = env.createTab();
  let count = 0;

  await tabA.run(
    "k1",
    async () => {
      count += 1;
      return `v${count}`;
    },
    { ttlMs: 5000 }
  );
  await sleep(5);

  const cachedB = await tabB.run(
    "k1",
    async () => {
      count += 1;
      return `v${count}`;
    },
    { ttlMs: 5000 }
  );
  assert.equal(cachedB, "v1");
  assert.equal(count, 1);

  tabA.invalidate("k1");
  await sleep(5);

  const afterInvalidate = await tabB.run(
    "k1",
    async () => {
      count += 1;
      return `v${count}`;
    },
    { ttlMs: 5000 }
  );
  assert.equal(afterInvalidate, "v2");
  assert.equal(count, 2);

  tabA.clear();
  await sleep(5);

  const afterClear = await tabB.run(
    "k1",
    async () => {
      count += 1;
      return `v${count}`;
    },
    { ttlMs: 5000 }
  );
  assert.equal(afterClear, "v3");
  assert.equal(count, 3);

  tabA.destroy();
  tabB.destroy();
});

test("falsy values and force option behave accurately", async () => {
  const env = createBrowserEnv();
  const tab = env.createTab();
  let count = 0;

  const v1 = await tab.run(
    "falsy",
    async () => {
      count += 1;
      return null;
    },
    { ttlMs: 5000 }
  );
  assert.equal(v1, null);

  const v2 = await tab.run(
    "falsy",
    async () => {
      count += 1;
      return "non-null";
    },
    { ttlMs: 5000 }
  );
  assert.equal(v2, null);
  assert.equal(count, 1);

  const v3 = await tab.run(
    "falsy",
    async () => {
      count += 1;
      return "forced";
    },
    { ttlMs: 5000, force: true }
  );
  assert.equal(v3, "forced");
  assert.equal(count, 2);

  tab.destroy();
});

test("default singleton crossTabFlight and CJS bundle maintain full API parity", async () => {
  clearFlights();
  let count = 0;
  const [a, b] = await Promise.all([
    crossTabFlight(
      "default:key",
      async () => {
        count += 1;
        await sleep(10);
        return 42;
      },
      { ttlMs: 5000 }
    ),
    crossTabFlight(
      "default:key",
      async () => {
        count += 1;
        return 99;
      },
      { ttlMs: 5000 }
    )
  ]);

  assert.equal(count, 1);
  assert.equal(a, 42);
  assert.equal(b, 42);
  invalidateFlight("default:key");

  assert.equal(typeof cjs.crossTabFlight, "function");
  assert.equal(typeof cjs.createTabFlight, "function");
  assert.equal(typeof cjs.invalidateFlight, "function");
  assert.equal(typeof cjs.clearFlights, "function");
  assert.equal(typeof cjs.FlightTimeoutError, "function");
  assert.equal(typeof cjs.FlightAbortError, "function");

  const cjsRes = await cjs.crossTabFlight("cjs:test", async () => "cjs-ok");
  assert.equal(cjsRes, "cjs-ok");
});

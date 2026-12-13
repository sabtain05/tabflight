export interface LockRequestOptionsLike {
  mode?: "exclusive" | "shared";
  ifAvailable?: boolean;
  steal?: boolean;
  signal?: AbortSignal;
}

export interface LockManagerLike {
  request<T>(
    name: string,
    callback: () => Promise<T> | T
  ): Promise<T>;
  request<T>(
    name: string,
    options: LockRequestOptionsLike,
    callback: () => Promise<T> | T
  ): Promise<T>;
}

export interface BroadcastMessageEventLike<T = unknown> {
  data: T;
}

export interface BroadcastChannelLike {
  onmessage: ((event: BroadcastMessageEventLike) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface BroadcastChannelConstructorLike {
  new (name: string): BroadcastChannelLike;
}

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
  code?: string | number;
  status?: number;
  cause?: unknown;
  props?: Record<string, unknown>;
}

export interface FlightContext {
  readonly key: string;
  readonly tabId: string;
  readonly signal: AbortSignal;
}

export interface FlightOptions {
  ttlMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  force?: boolean;
  persist?: boolean;
}

export interface TabFlightConfig {
  namespace?: string;
  ttlMs?: number;
  timeoutMs?: number;
  persist?: boolean;
  locks?: LockManagerLike | null;
  BroadcastChannel?: BroadcastChannelConstructorLike | null;
  storage?: StorageLike | null;
  now?: () => number;
}

export interface TabFlightInstance {
  readonly tabId: string;
  run<T>(
    key: string,
    fn: (context: FlightContext) => Promise<T> | T,
    options?: FlightOptions
  ): Promise<T>;
  invalidate(key: string): void;
  clear(): void;
  destroy(): void;
}

export type FlightChannelMessage =
  | {
      t: "r";
      k: string;
      f: string;
      v: unknown;
      c: number;
      ttl: number;
      s: string;
    }
  | {
      t: "e";
      k: string;
      f: string;
      e: SerializedError;
      c: number;
      s: string;
    }
  | {
      t: "i";
      k: string;
      s: string;
    }
  | {
      t: "x";
      s: string;
    };

export interface CacheEntry {
  value: unknown;
  completedAt: number;
  ttlMs: number;
}

export type StorageRecord =
  | {
      s: 1;
      v: unknown;
      c: number;
      ttl: number;
    }
  | {
      s: 0;
      e: SerializedError;
      c: number;
      ttl: number;
    };

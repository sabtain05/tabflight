export class FlightTimeoutError extends Error {
  readonly code = "TABFLIGHT_TIMEOUT";
  readonly key: string;
  readonly timeoutMs: number;

  constructor(key: string, timeoutMs: number) {
    super(`tabflight timed out after ${timeoutMs}ms for key "${key}"`);
    this.name = "FlightTimeoutError";
    this.key = key;
    this.timeoutMs = timeoutMs;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class FlightAbortError extends Error {
  readonly code = "TABFLIGHT_ABORTED";
  readonly key: string;

  constructor(key: string, reason?: unknown) {
    const message =
      reason instanceof Error && reason.message
        ? reason.message
        : `tabflight aborted for key "${key}"`;
    super(message);
    this.name = "AbortError";
    this.key = key;
    if (reason !== undefined) {
      (this as Error & { cause?: unknown }).cause = reason;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

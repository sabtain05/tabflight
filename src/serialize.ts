import type { SerializedError } from "./types.js";

const RESERVED = new Set(["name", "message", "stack", "code", "status", "cause"]);

function isPlain(v: unknown, d = 0): boolean {
  if (d > 4) return false;
  if (v === null || v === undefined || typeof v !== "object") {
    return typeof v !== "function" && typeof v !== "symbol" && typeof v !== "bigint";
  }
  if (Array.isArray(v)) return v.every((i) => isPlain(i, d + 1));
  const p = Object.getPrototypeOf(v);
  return (p === Object.prototype || p === null) && Object.values(v).every((i) => isPlain(i, d + 1));
}

export function serializeError(err: unknown): SerializedError {
  if (err && typeof err === "object") {
    const r = err as Record<string, unknown>;
    const out: SerializedError = {
      name: typeof r.name === "string" && r.name ? r.name : "Error",
      message: typeof r.message === "string" ? r.message : String(err)
    };
    if (typeof r.stack === "string") out.stack = r.stack;
    if (typeof r.code === "string" || typeof r.code === "number") out.code = r.code;
    if (typeof r.status === "number") out.status = r.status;
    if (r.cause !== undefined && isPlain(r.cause)) out.cause = r.cause;
    if (err instanceof Error) {
      const props: Record<string, unknown> = {};
      let any = false;
      for (const k of Object.keys(r)) {
        if (!RESERVED.has(k) && isPlain(r[k])) {
          props[k] = r[k];
          any = true;
        }
      }
      if (any) out.props = props;
    }
    return out;
  }
  return { name: "Error", message: String(err) };
}

export function deserializeError(s: SerializedError): Error {
  const err = new Error(s.message) as Error & Record<string, unknown>;
  err.name = s.name || "Error";
  if (s.stack !== undefined) err.stack = s.stack;
  if (s.code !== undefined) err.code = s.code;
  if (s.status !== undefined) err.status = s.status;
  if (s.cause !== undefined) err.cause = s.cause;
  if (s.props) Object.assign(err, s.props);
  return err;
}

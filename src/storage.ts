import type { StorageLike, StorageRecord } from "./types.js";

export function readStorageRecord(storage: StorageLike | null, key: string): StorageRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<StorageRecord>;
    return (p.s === 1 || p.s === 0) && typeof p.c === "number" && typeof p.ttl === "number"
      ? (p as StorageRecord)
      : null;
  } catch {
    return null;
  }
}

export function writeStorageRecord(
  storage: StorageLike | null,
  key: string,
  record: StorageRecord
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(record));
  } catch {}
}

export function removeStorageRecord(storage: StorageLike | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {}
}

export function clearStorageNamespace(storage: StorageLike | null, prefix: string): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {}
}

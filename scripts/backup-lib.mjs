/** Turning Firestore values into plain JSON and back, for backups. Pure functions. */
import { Timestamp } from "firebase-admin/firestore";

/** Firestore value -> JSON. Timestamps become { "__timestamp": ISO string }. */
export function toPlain(value) {
  if (value instanceof Timestamp) return { __timestamp: value.toDate().toISOString() };
  if (value instanceof Date) return { __timestamp: value.toISOString() };
  if (Array.isArray(value)) return value.map(toPlain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toPlain(v)]));
  }
  return value;
}

/** JSON from a backup -> Firestore value. */
export function fromPlain(value) {
  if (Array.isArray(value)) return value.map(fromPlain);
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === "__timestamp") return Timestamp.fromDate(new Date(value.__timestamp));
    return Object.fromEntries(keys.map((k) => [k, fromPlain(value[k])]));
  }
  return value;
}

/** Same data? Compares the JSON form, so key order does not matter. */
export function sameData(a, b) {
  const canon = (v) =>
    Array.isArray(v) ? v.map(canon)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
    : v;
  return JSON.stringify(canon(toPlain(a))) === JSON.stringify(canon(toPlain(b)));
}

/** Backup file names, oldest first, beyond the newest `keep`. */
export function oldBackups(names, keep) {
  const ours = names.filter((n) => /^cfss-\d{4}-\d{2}-\d{2}_\d{4}\.json\.gz$/.test(n)).sort();
  return ours.slice(0, Math.max(0, ours.length - keep));
}

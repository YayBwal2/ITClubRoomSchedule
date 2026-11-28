/**
 * Small in-memory rate limiter. Counts are kept per server instance and reset on
 * restart, so it slows abuse but does not replace limits at the hosting platform.
 */
const MAX_TRACKED_KEYS = 10_000;
const hits = new Map<string, number[]>();

/** Record one request for `key`; true when it exceeds `limit` per `windowMs`. */
export function isRateLimited(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now()
): boolean {
  const recent = (hits.get(key) ?? []).filter((time) => now - time < windowMs);
  const limited = recent.length >= limit;
  if (!limited) recent.push(now);

  // Re-insert so the oldest untouched key is first in line for removal.
  hits.delete(key);
  hits.set(key, recent);
  if (hits.size > MAX_TRACKED_KEYS) {
    hits.delete(hits.keys().next().value!);
  }

  return limited;
}

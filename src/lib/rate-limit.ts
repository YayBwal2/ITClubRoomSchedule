import { createHash } from "node:crypto";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { COLLECTIONS } from "@/lib/firebase/collections";

const MAX_TRACKED_KEYS = 10_000;
const hits = new Map<string, number[]>();

/**
 * Per-instance limiter held in memory: free and fast, used to turn away floods
 * before they reach the database.
 * Record one request for `key`; true when it exceeds `limit` per `windowMs`.
 */
export function isRateLimitedLocally(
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

/**
 * Limit shared by every server instance, counted in Firestore in fixed windows.
 * Each allowed call costs one read and one write, so use it only after the
 * caller is authenticated. If Firestore cannot be reached, the request is
 * allowed and only the per-instance limit applies.
 */
export async function isRateLimited(
  db: Firestore,
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now()
): Promise<boolean> {
  if (isRateLimitedLocally(key, limit, windowMs, now)) return true;

  // Hashed, so keys are safe as document IDs and user IDs are not repeated.
  const ref = db
    .collection(COLLECTIONS.RATE_LIMITS)
    .doc(createHash("sha256").update(key).digest("hex"));

  try {
    return await db.runTransaction(async (tx) => {
      const saved = (await tx.get(ref)).data() as
        | { window_start: number; count: number }
        | undefined;
      const current =
        saved && now - saved.window_start < windowMs
          ? saved
          : { window_start: now, count: 0 };
      if (current.count >= limit) return true;

      tx.set(ref, {
        window_start: current.window_start,
        count: current.count + 1,
        // A Firestore TTL policy on this field removes finished windows.
        expires_at: Timestamp.fromMillis(current.window_start + windowMs),
      });
      return false;
    });
  } catch (err) {
    console.error("Shared rate limit unavailable", err);
    return false;
  }
}

/**
 * The visitor's address, for limits on requests made before signing in. Nginx
 * sets X-Real-IP to the address it saw; X-Forwarded-For may start with
 * whatever the visitor sent, so only its last entry (added by our own proxy)
 * is used.
 */
export function clientAddress(headers: { get(name: string): string | null }): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for")?.split(",").pop()?.trim();
  return forwarded || "unknown";
}

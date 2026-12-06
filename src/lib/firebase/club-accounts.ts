/**
 * One club, one coordinator account. A club's name is compared without
 * capitals or extra spaces, so "IT Club" and "it  club" are the same club.
 */
import type { Firestore } from "firebase-admin/firestore";
import { COLLECTIONS } from "@/lib/firebase/collections";

export const clubKey = (name: string | null | undefined) =>
  (name ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

/** The active coordinator account that already has this club, other than `exceptId`. */
export async function findClubOwner(
  db: Firestore,
  club: string,
  exceptId?: string
): Promise<{ id: string; full_name: string; email: string } | null> {
  const key = clubKey(club);
  if (!key) return null;
  const snap = await db
    .collection(COLLECTIONS.PROFILES)
    .where("role", "==", "coordinator")
    .get();
  const owner = snap.docs.find((doc) => {
    const data = doc.data();
    return doc.id !== exceptId && data.is_active !== false && clubKey(data.club_name) === key;
  });
  if (!owner) return null;
  const data = owner.data();
  return { id: owner.id, full_name: String(data.full_name ?? ""), email: String(data.email ?? "") };
}

export function clubTakenMessage(club: string, owner: { full_name: string; email: string }) {
  return `"${club}" already has a coordinator account (${owner.full_name}, ${owner.email}). Each club has one account.`;
}

/**
 * Put every request made from a coordinator account under that account's club.
 * Requests made before one-account-per-club carry whatever name was typed then
 * ("MM" for "IT Club"). Only the club name changes. Returns how many changed.
 */
export async function relabelClubRequests(
  db: Firestore,
  coordinatorId: string,
  club: string
): Promise<number> {
  const name = club.trim();
  if (!name) return 0;
  const snap = await db
    .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
    .where("coordinator_id", "==", coordinatorId)
    .get();
  const stale = snap.docs.filter((doc) => doc.data().club_name !== name);
  // A batch holds at most 500 writes.
  for (let i = 0; i < stale.length; i += 400) {
    const batch = db.batch();
    for (const doc of stale.slice(i, i + 400)) batch.update(doc.ref, { club_name: name });
    await batch.commit();
  }
  return stale.length;
}

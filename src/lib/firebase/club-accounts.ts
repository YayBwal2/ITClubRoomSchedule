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

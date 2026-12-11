"use server";

import {
  COLLECTIONS,
  buildAuditUpdateFields,
  isDocumentId,
} from "@/lib/firebase/collections";
import { getAuthenticatedActor } from "@/lib/firebase/admin";
import { errorMessage, requireActor } from "@/lib/firebase/action-helpers";
import { writeAuditLogInTransaction } from "@/lib/firebase/overlap";
import { clubTakenMessage, findClubOwner, relabelClubRequests } from "@/lib/firebase/club-accounts";
import { isRateLimited } from "@/lib/rate-limit";
import { SSE_DUTIES } from "@/lib/permissions";
import { Profile, SseDuty, UserRole } from "@/types/database";

const USER_ROLES: readonly UserRole[] = ["coordinator", "sse", "admin"];

/** Trimmed text, null when left empty, or undefined when the value is invalid. */
function optionalText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > maxLength ? undefined : text || null;
}

export async function getCurrentProfile(): Promise<{
  data: Profile | null;
  error: string | null;
}> {
  try {
    // Not requireActor: an account that must choose a new password still
    // needs its profile, to be sent to the new-password screen.
    const actor = await getAuthenticatedActor();
    if (!actor) return { data: null, error: "Unauthorized. Please log in first." };
    return { data: actor.profile, error: null };
  } catch (err) {
    return { data: null, error: errorMessage(err, "Failed to fetch current profile") };
  }
}

export async function getProfiles(): Promise<{
  data: Profile[] | null;
  error: string | null;
}> {
  try {
    const auth = await requireActor(
      ["admin", "sse"],
      "Forbidden: Only Admin or SSE can list all profiles."
    );
    if (!auth.ok) return { data: null, error: auth.error };

    const snap = await auth.db
      .collection(COLLECTIONS.PROFILES)
      .orderBy("created_at", "desc")
      .get();

    return {
      data: snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Profile),
      error: null,
    };
  } catch (err) {
    return { data: null, error: errorMessage(err, "Failed to fetch profiles") };
  }
}

/** A user's own name and phone. The club is set by an Admin (one account per club). */
export async function updateOwnProfile(payload: {
  full_name: string;
  phone_number?: string | null;
}): Promise<{ success: boolean; error: string | null; data?: Profile }> {
  try {
    const auth = await requireActor();
    if (!auth.ok) return { success: false, error: auth.error };
    if (await isRateLimited(auth.db, `profile:${auth.actor.uid}`, 20, 60_000)) {
      return {
        success: false,
        error: "Too many requests. Please wait a minute and try again.",
      };
    }

    const fullName = optionalText(payload?.full_name, 120);
    const phoneNumber = optionalText(payload?.phone_number, 40);
    if (!fullName) {
      return { success: false, error: "Full name must be 1 to 120 characters." };
    }
    if (phoneNumber === undefined) {
      return { success: false, error: "Phone number must be 40 characters or fewer." };
    }

    const { actor, db } = auth;
    const docRef = db.collection(COLLECTIONS.PROFILES).doc(actor.uid);

    const updated = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const commonFields = {
        full_name: fullName,
        phone_number: phoneNumber,
      };

      // Never recreate a profile here: removing it is how access is withdrawn.
      if (!snap.exists) throw new Error("Profile not found.");

      const updates = { ...commonFields, ...buildAuditUpdateFields(actor.uid) };
      tx.update(docRef, updates);
      writeAuditLogInTransaction(tx, db, {
        collection: "profiles",
        document_id: actor.uid,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
      });

      return { id: snap.id, ...snap.data(), ...updates } as Profile;
    });

    return { success: true, error: null, data: updated };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to update profile") };
  }
}

export async function adminUpdateUserRole(
  targetUserId: string,
  role: UserRole,
  isActive?: boolean
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(
      ["admin"],
      "Forbidden: Only Admins can change user roles."
    );
    if (!auth.ok) return { success: false, error: auth.error };

    const { actor, db } = auth;
    if (!isDocumentId(targetUserId)) {
      return { success: false, error: "Invalid user ID." };
    }
    if (!USER_ROLES.includes(role)) {
      return { success: false, error: "Please select a valid role." };
    }
    if (isActive !== undefined && typeof isActive !== "boolean") {
      return { success: false, error: "Active status must be true or false." };
    }
    if (targetUserId === actor.uid && (role !== "admin" || isActive === false)) {
      return {
        success: false,
        error: "You cannot remove your own Admin access. Ask another Admin.",
      };
    }
    const targetRef = db.collection(COLLECTIONS.PROFILES).doc(targetUserId);

    const clubName = await db.runTransaction(async (tx) => {
      const snap = await tx.get(targetRef);
      if (!snap.exists) throw new Error("Target profile not found.");
      if (role === "coordinator" && snap.data()?.role !== "coordinator") {
        const club = String(snap.data()?.club_name ?? "").trim();
        if (!club) throw new Error("Give the account its club first, then make it a coordinator.");
        const owner = await findClubOwner(db, club, targetUserId);
        if (owner) throw new Error(clubTakenMessage(club, owner));
      }

      tx.update(targetRef, {
        role,
        // Duties belong to the SSE role and do not come back with it later.
        ...(role === "sse" ? {} : { sse_duties: [] }),
        ...(isActive === undefined ? {} : { is_active: isActive }),
        ...buildAuditUpdateFields(actor.uid),
      });
      writeAuditLogInTransaction(tx, db, {
        collection: "profiles",
        document_id: targetUserId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: {
          role,
          ...(isActive === undefined ? {} : { is_active: isActive }),
        },
      });
      return String(snap.data()?.club_name ?? "").trim();
    });
    if (role === "coordinator") await relabelClubRequests(db, targetUserId, clubName);

    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to update user role") };
  }
}

/** Set the club an account belongs to. A coordinator must have one, and only one account per club. */
export async function adminSetClubName(
  targetUserId: string,
  clubName: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(["admin"], "Forbidden: Only Admins can change clubs.");
    if (!auth.ok) return { success: false, error: auth.error };
    const { actor, db } = auth;
    if (!isDocumentId(targetUserId)) return { success: false, error: "Invalid user ID." };
    const club = optionalText(clubName, 120);
    if (club === undefined) {
      return { success: false, error: "Club name must be 120 characters or fewer." };
    }
    const targetRef = db.collection(COLLECTIONS.PROFILES).doc(targetUserId);

    const isCoordinator = await db.runTransaction(async (tx) => {
      const snap = await tx.get(targetRef);
      if (!snap.exists) throw new Error("Target profile not found.");
      if (snap.data()?.role === "coordinator") {
        if (!club) throw new Error("A coordinator account needs its club's name.");
        const owner = await findClubOwner(db, club, targetUserId);
        if (owner) throw new Error(clubTakenMessage(club, owner));
      }
      tx.update(targetRef, { club_name: club, ...buildAuditUpdateFields(actor.uid) });
      writeAuditLogInTransaction(tx, db, {
        collection: "profiles",
        document_id: targetUserId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { club_name: club },
      });
      return snap.data()?.role === "coordinator";
    });
    // The club's requests follow its new name.
    if (isCoordinator && club) await relabelClubRequests(db, targetUserId, club);
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to change the club") };
  }
}

/** Choose what an SSE may change. An empty list makes the account view-only. */
export async function adminSetSseDuties(
  targetUserId: string,
  duties: SseDuty[]
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(
      ["admin"],
      "Forbidden: Only Admins can change SSE duties."
    );
    if (!auth.ok) return { success: false, error: auth.error };

    const { actor, db } = auth;
    if (!isDocumentId(targetUserId)) {
      return { success: false, error: "Invalid user ID." };
    }
    const known = SSE_DUTIES.map((duty) => duty.value);
    if (!Array.isArray(duties) || duties.some((d) => !known.includes(d))) {
      return { success: false, error: "Please choose valid SSE duties." };
    }
    const next = known.filter((duty) => duties.includes(duty));
    const targetRef = db.collection(COLLECTIONS.PROFILES).doc(targetUserId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(targetRef);
      if (!snap.exists) throw new Error("Target profile not found.");
      if ((snap.data() as Profile).role !== "sse") {
        throw new Error("Only SSE accounts have duties.");
      }
      tx.update(targetRef, {
        sse_duties: next,
        ...buildAuditUpdateFields(actor.uid),
      });
      writeAuditLogInTransaction(tx, db, {
        collection: "profiles",
        document_id: targetUserId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { sse_duties: next },
      });
    });

    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to change duties") };
  }
}

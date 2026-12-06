"use server";

/**
 * Forgotten passwords, without email: the person asks on the sign-in page, an
 * Admin sets a temporary password and gives it to them in person, and the
 * next sign-in must replace it. Accounts an Admin creates start the same way.
 */
import { headers } from "next/headers";
import { FieldValue } from "firebase-admin/firestore";
import { getAuthenticatedActor, getFirebaseAdmin } from "@/lib/firebase/admin";
import { errorMessage, requireActor } from "@/lib/firebase/action-helpers";
import { COLLECTIONS, buildAuditUpdateFields, isDocumentId } from "@/lib/firebase/collections";
import { writeAuditLogInTransaction } from "@/lib/firebase/overlap";
import { clientAddress, isRateLimited, isRateLimitedLocally } from "@/lib/rate-limit";
import { resolveLoginEmail } from "@/lib/login-email";
import { PasswordResetRequest } from "@/types/database";

/**
 * The same reply whether or not the account exists, so the form cannot be used
 * to find out which emails have accounts.
 */
const REQUEST_SENT =
  "Request sent. If this account exists, an Admin will give you a temporary password in person.";
const TOO_MANY = "Too many requests. Please wait a few minutes and try again.";

function checkPassword(password: unknown, what: string): string | null {
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    return `The ${what} must be 8 to 128 characters.`;
  }
  return null;
}

function firebasePasswordError(err: unknown): string | null {
  const code = (err as { code?: string })?.code;
  return code === "auth/invalid-password" || code === "auth/password-does-not-meet-requirements"
    ? "Firebase did not accept that password. Try a longer one."
    : null;
}

/** Sign-in page, before signing in: ask an Admin for a new password. */
export async function requestPasswordReset(
  usernameOrEmail: string
): Promise<{ success: boolean; error: string | null; message?: string }> {
  try {
    if (
      typeof usernameOrEmail !== "string" ||
      !usernameOrEmail.trim() ||
      usernameOrEmail.length > 200
    ) {
      return { success: false, error: "Enter your email or username." };
    }
    const address = clientAddress(await headers());
    if (isRateLimitedLocally(`reset-address:${address}`, 5, 10 * 60_000)) {
      return { success: false, error: TOO_MANY };
    }

    const email = resolveLoginEmail(usernameOrEmail);
    const sent = { success: true, error: null, message: REQUEST_SENT };
    const { auth, db } = getFirebaseAdmin();
    // Repeats for one account are dropped quietly, so nobody can flood the list.
    if (await isRateLimited(db, `reset:${email}`, 3, 60 * 60_000)) return sent;

    let uid: string;
    try {
      uid = (await auth.getUserByEmail(email)).uid;
    } catch (err) {
      if ((err as { code?: string }).code === "auth/user-not-found") return sent;
      throw err;
    }

    const profileRef = db.collection(COLLECTIONS.PROFILES).doc(uid);
    const requestRef = db.collection(COLLECTIONS.PASSWORD_RESETS).doc(uid);
    await db.runTransaction(async (tx) => {
      const profile = await tx.get(profileRef);
      const existing = await tx.get(requestRef);
      const data = profile.data();
      // Accounts without access, or switched off, get nothing.
      if (!profile.exists || !data || data.is_active === false) return;
      const now = new Date().toISOString();
      const earlier = existing.data();
      tx.set(requestRef, {
        email: String(data.email ?? email),
        full_name: String(data.full_name ?? ""),
        role: data.role,
        club_name: data.club_name ?? null,
        requested_at: earlier?.requested_at ?? now,
        last_requested_at: now,
        times: Number(earlier?.times ?? 0) + 1,
      });
    });
    return sent;
  } catch (err) {
    console.error("Password reset request failed", err);
    return { success: false, error: "The request could not be sent. Please try again." };
  }
}

/** Users page: who is waiting for a new password, newest first. Admins only. */
export async function getPasswordResetRequests(): Promise<{
  data: PasswordResetRequest[] | null;
  error: string | null;
}> {
  try {
    const auth = await requireActor(["admin"], "Forbidden: Only Admins can reset passwords.");
    if (!auth.ok) return { data: null, error: auth.error };
    const snap = await auth.db
      .collection(COLLECTIONS.PASSWORD_RESETS)
      .orderBy("last_requested_at", "desc")
      .get();
    return {
      data: snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as PasswordResetRequest),
      error: null,
    };
  } catch (err) {
    return { data: null, error: errorMessage(err, "Failed to load password requests") };
  }
}

/**
 * Give an account a temporary password, to hand over in person. It signs the
 * account out everywhere, and its next sign-in must choose a new password.
 */
export async function adminSetTemporaryPassword(
  userId: string,
  temporaryPassword: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(["admin"], "Forbidden: Only Admins can reset passwords.");
    if (!auth.ok) return { success: false, error: auth.error };
    const { actor, db } = auth;
    if (!isDocumentId(userId)) return { success: false, error: "Invalid user ID." };
    if (userId === actor.uid) {
      return { success: false, error: "Change your own password on your Profile page." };
    }
    const invalid = checkPassword(temporaryPassword, "temporary password");
    if (invalid) return { success: false, error: invalid };

    const profileRef = db.collection(COLLECTIONS.PROFILES).doc(userId);
    if (!(await profileRef.get()).exists) {
      return { success: false, error: "That account was not found." };
    }

    const firebaseAuth = getFirebaseAdmin().auth;
    try {
      await firebaseAuth.updateUser(userId, { password: temporaryPassword });
    } catch (err) {
      const message = firebasePasswordError(err);
      if (message) return { success: false, error: message };
      throw err;
    }
    await db.runTransaction(async (tx) => {
      tx.update(profileRef, {
        must_change_password: true,
        ...buildAuditUpdateFields(actor.uid),
      });
      tx.delete(db.collection(COLLECTIONS.PASSWORD_RESETS).doc(userId));
      writeAuditLogInTransaction(tx, db, {
        collection: "profiles",
        document_id: userId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        // Never the password itself.
        details: { password: "temporary password set" },
      });
    });
    // Anyone still signed in to the account is signed out.
    await firebaseAuth.revokeRefreshTokens(userId);
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to set the temporary password") };
  }
}

/** Remove a request without changing the password (a mistake, or not a real person). */
export async function adminDismissPasswordReset(
  userId: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(["admin"], "Forbidden: Only Admins can reset passwords.");
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(userId)) return { success: false, error: "Invalid user ID." };
    await auth.db.collection(COLLECTIONS.PASSWORD_RESETS).doc(userId).delete();
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to dismiss the request") };
  }
}

/**
 * First sign-in after a temporary password: choose your own. Only for accounts
 * that must change it; everyone else uses the Profile page, which asks for the
 * current password. Afterwards every session ends, and the browser signs in
 * again with the new password.
 */
export async function setNewPassword(
  newPassword: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const actor = await getAuthenticatedActor();
    if (!actor) return { success: false, error: "Unauthorized. Please log in first." };
    if (!actor.profile.must_change_password) {
      return { success: false, error: "Change your password on your Profile page." };
    }
    const invalid = checkPassword(newPassword, "new password");
    if (invalid) return { success: false, error: invalid };

    const { auth, db } = getFirebaseAdmin();
    if (await isRateLimited(db, `new-password:${actor.uid}`, 10, 60_000)) {
      return { success: false, error: TOO_MANY };
    }
    try {
      await auth.updateUser(actor.uid, { password: newPassword });
    } catch (err) {
      const message = firebasePasswordError(err);
      if (message) return { success: false, error: message };
      throw err;
    }
    const profileRef = db.collection(COLLECTIONS.PROFILES).doc(actor.uid);
    await db.runTransaction(async (tx) => {
      tx.update(profileRef, {
        must_change_password: FieldValue.delete(),
        ...buildAuditUpdateFields(actor.uid),
      });
      writeAuditLogInTransaction(tx, db, {
        collection: "profiles",
        document_id: actor.uid,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { password: "changed from the temporary one" },
      });
    });
    await auth.revokeRefreshTokens(actor.uid);
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to save the new password") };
  }
}

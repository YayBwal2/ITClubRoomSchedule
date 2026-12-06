import type { Firestore } from "firebase-admin/firestore";
import {
  AuthenticatedActor,
  getAuthenticatedActor,
  getFirebaseAdmin,
} from "@/lib/firebase/admin";
import { hasRequiredRole } from "@/lib/firebase/overlap";
import { canEditTimetable, canReviewRequests } from "@/lib/permissions";
import { ActivityProposal, Booking, UserRole } from "@/types/database";

export const MUST_CHANGE_PASSWORD =
  "Please choose a new password first.";

export type ActorCheckResult =
  | { ok: true; actor: AuthenticatedActor; db: Firestore }
  | { ok: false; error: string };

/**
 * Authenticate the current caller and optionally verify they hold one of `allowedRoles`.
 */
export async function requireActor(
  allowedRoles?: readonly UserRole[],
  forbiddenMessage = "Forbidden: You do not have permission to perform this action."
): Promise<ActorCheckResult> {
  const actor = await getAuthenticatedActor();
  if (!actor) {
    return { ok: false, error: "Unauthorized. Please log in first." };
  }
  // After an Admin sets a temporary password, nothing else works until the
  // owner chooses their own (src/actions/passwords.ts, setNewPassword).
  if (actor.profile.must_change_password) {
    return { ok: false, error: MUST_CHANGE_PASSWORD };
  }

  if (allowedRoles && !hasRequiredRole(actor.role, allowedRoles)) {
    return { ok: false, error: forbiddenMessage };
  }

  const { db } = getFirebaseAdmin();
  return { ok: true, actor, db };
}

async function requireAbility(
  allowed: typeof canReviewRequests,
  forbiddenMessage: string
): Promise<ActorCheckResult> {
  const auth = await requireActor();
  if (!auth.ok) return auth;
  const { role, profile } = auth.actor;
  return allowed({ role, sse_duties: profile.sse_duties })
    ? auth
    : { ok: false, error: forbiddenMessage };
}

/** Admin, or an SSE whose duty is club requests. */
export async function requireReviewer(forbiddenMessage: string) {
  return requireAbility(canReviewRequests, forbiddenMessage);
}

/** Admin, or an SSE whose duty is the class timetable. */
export async function requireTimetableEditor(forbiddenMessage: string) {
  return requireAbility(canEditTimetable, forbiddenMessage);
}

/**
 * Message to send to the browser. Our own checks throw plain `Error`s written
 * for users. Anything else (Firebase, gRPC, programming errors) may reveal
 * internals, so it is logged on the server and replaced with `fallback`.
 */
export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.constructor === Error && !("code" in err)) {
    return err.message;
  }
  console.error(fallback, err);
  return fallback;
}

/**
 * Map an ActivityProposal record into the legacy Booking shape.
 */
export function mapProposalToBooking(p: ActivityProposal): Booking {
  return {
    id: p.id,
    room_id: p.room_id,
    user_id: p.coordinator_id,
    title: p.title,
    description: p.description,
    start_time: `${p.activity_date}T${p.start_time}`,
    end_time: `${p.activity_date}T${p.end_time}`,
    status: p.status,
    rejection_reason: p.rejection_reason ?? null,
    reviewed_by: p.reviewed_by ?? null,
    reviewed_at: p.reviewed_at ?? null,
    created_at: p.created_at,
    updated_at: p.updated_at,
    created_by: p.created_by,
    updated_by: p.updated_by,
  };
}

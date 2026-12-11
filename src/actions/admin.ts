"use server";

import { shortClassName } from "@/lib/class-names";
import { lecturerKey } from "@/lib/class-periods";
import { clubTakenMessage, findClubOwner } from "@/lib/firebase/club-accounts";
import {
  COLLECTIONS,
  buildAuditCreateFields,
  buildAuditUpdateFields,
  getDayOfWeekFromDate,
  getTimeWindow,
  getTodayYangonDate,
  isCalendarDate,
  isDocumentId,
  parseTimeToMinutes,
} from "@/lib/firebase/collections";
import {
  errorMessage,
  mapProposalToBooking,
  requireActor,
  requireReviewer,
  requireTimetableEditor,
} from "@/lib/firebase/action-helpers";
import {
  assertLecturerFree,
  assertNoRoomOverlap,
  assertReplacedClassesCanReturn,
  writeAuditLogInTransaction,
} from "@/lib/firebase/overlap";
import { classesOnDate, isWithinRange } from "@/lib/class-dates";
import { getFirebaseAdmin } from "@/lib/firebase/admin";
import {
  ActivityProposal,
  Booking,
  ClassSchedule,
  DayOfWeek,
  Profile,
  ProposalStatus,
  RoomBusySlot,
  UserRole,
} from "@/types/database";

/*
 * Authorization model for every action in this file:
 * - Read queries: Admin and SSE.
 * - Answering club requests: Admin, or an SSE with the "club" duty.
 * - Changing classes: Admin, or an SSE with the "class" duty.
 * - Deleting records and granting access: Admin only.
 */

const VIEWER_ROLES = ["admin", "sse"] as const;
const ADMIN_ROLES = ["admin"] as const;
const MAX_REASON_LENGTH = 500;
const PROPOSAL_STATUSES: readonly ProposalStatus[] = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
];
const DAYS_OF_WEEK: readonly DayOfWeek[] = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

export type TimetableSession = RoomBusySlot & {
  campus: string;
  room_id: string;
  room_name: string;
};

// ---------------------------------------------------------------------------
// Proposal review: view queries (Admin + SSE)
// ---------------------------------------------------------------------------

export async function getPendingProposals(): Promise<{
  data: ActivityProposal[] | null;
  error: string | null;
}> {
  return getProposalsForReview({ status: "pending" });
}

/**
 * The Overview screen's data in one request (see getScheduleBoard for why).
 * Each of the reads below checks the caller itself.
 */
export async function getOverview(date: string): Promise<{
  data: { sessions: TimetableSession[]; pending: ActivityProposal[] } | null;
  error: string | null;
}> {
  const [timetable, pending] = await Promise.all([
    getTimetableForDate({ date }),
    getPendingProposals(),
  ]);
  if (!timetable.data || !pending.data) {
    return { data: null, error: timetable.error || pending.error };
  }
  return {
    data: { sessions: timetable.data, pending: pending.data },
    error: null,
  };
}

/**
 * List proposals for the review dashboard, newest first, with optional filters.
 */
export async function getProposalsForReview(filters?: {
  status?: ProposalStatus;
  campus?: string;
  activityDate?: string;
}): Promise<{ data: ActivityProposal[] | null; error: string | null }> {
  try {
    const auth = await requireActor(
      VIEWER_ROLES,
      "Forbidden: Only Admin or SSE can view the approval queue."
    );
    if (!auth.ok) return { data: null, error: auth.error };

    const { status, campus, activityDate } = filters ?? {};
    if (status && !PROPOSAL_STATUSES.includes(status)) {
      return { data: null, error: "Invalid proposal status filter." };
    }

    let query: FirebaseFirestore.Query = auth.db.collection(
      COLLECTIONS.ACTIVITY_PROPOSALS
    );
    if (status) query = query.where("status", "==", status);

    const snap = await query.orderBy("created_at", "desc").get();
    const proposals = snap.docs
      .map((doc) => ({ ...doc.data(), id: doc.id }) as ActivityProposal)
      // Filtered here so these combinations need no extra composite indexes.
      .filter((p) => !campus || p.campus === campus)
      .filter((p) => !activityDate || p.activity_date === activityDate);

    return { data: proposals, error: null };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch proposals"),
    };
  }
}

export async function getProposalForReview(
  proposalId: string
): Promise<{ data: ActivityProposal | null; error: string | null }> {
  try {
    const auth = await requireActor(
      VIEWER_ROLES,
      "Forbidden: Only Admin or SSE can view proposal details."
    );
    if (!auth.ok) return { data: null, error: auth.error };
    if (!isDocumentId(proposalId)) {
      return { data: null, error: "Invalid proposal ID." };
    }

    const snap = await auth.db
      .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
      .doc(proposalId)
      .get();
    if (!snap.exists) return { data: null, error: "Proposal not found." };

    return {
      data: { ...snap.data(), id: snap.id } as ActivityProposal,
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch the proposal"),
    };
  }
}

// ---------------------------------------------------------------------------
// Proposal review: approve / reject (Admin only)
// ---------------------------------------------------------------------------

/**
 * Approve or reject a pending proposal. Rejecting requires a reason.
 * Approval re-checks the date, times, room availability and capacity inside the
 * same transaction that writes the decision. Older proposals may predate
 * current validation, so stored values are re-checked.
 * Pass the `updated_at` the reviewer saw to refuse a proposal edited since.
 */
export async function reviewActivityProposal(
  proposalId: string,
  status: "approved" | "rejected",
  rejectionReason?: string,
  expectedUpdatedAt?: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireReviewer(
      "Forbidden: Only Admin or the club SSE can approve or reject proposals."
    );
    if (!auth.ok) return { success: false, error: auth.error };

    if (!isDocumentId(proposalId)) {
      return { success: false, error: "Invalid proposal ID." };
    }
    if (status !== "approved" && status !== "rejected") {
      return {
        success: false,
        error: "Invalid decision: choose approved or rejected.",
      };
    }

    let reason: string | null = null;
    if (status === "rejected") {
      reason =
        typeof rejectionReason === "string" ? rejectionReason.trim() : "";
      if (!reason) {
        return {
          success: false,
          error: "Please provide a reason for rejecting this proposal.",
        };
      }
      if (reason.length > MAX_REASON_LENGTH) {
        return {
          success: false,
          error: `Rejection reason must be ${MAX_REASON_LENGTH} characters or fewer.`,
        };
      }
    }

    const { actor, db } = auth;
    const proposalRef = db
      .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
      .doc(proposalId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(proposalRef);
      if (!snap.exists) throw new Error("Proposal not found.");

      const proposal = snap.data() as ActivityProposal;
      if (proposal.status !== "pending") {
        throw new Error(
          `Only pending proposals can be reviewed. This one is already "${proposal.status}".`
        );
      }

      if (expectedUpdatedAt && proposal.updated_at !== expectedUpdatedAt) {
        throw new Error(
          "This proposal was changed after you opened it. Close this, check the new details and review it again."
        );
      }

      // Minute values to save with an approval, recomputed from the times shown.
      let approvedMinutes = {};

      if (status === "approved") {
        if (!isCalendarDate(proposal.activity_date)) {
          throw new Error(
            "This proposal has an invalid activity date. Reject it and ask for a new submission."
          );
        }
        if (proposal.activity_date < getTodayYangonDate()) {
          throw new Error(
            "Cannot approve a proposal whose activity date has passed. Reject it instead."
          );
        }

        const startMinutes = parseTimeToMinutes(proposal.start_time);
        const endMinutes = parseTimeToMinutes(proposal.end_time);
        if (startMinutes < 0 || endMinutes < 0 || endMinutes <= startMinutes) {
          throw new Error(
            "This proposal has an invalid time slot. Reject it and ask for a new submission."
          );
        }

        const room = await assertNoRoomOverlap(tx, db, {
          roomId: proposal.room_id,
          activityDate: proposal.activity_date,
          startMinutes,
          endMinutes,
          excludeProposalId: proposalId,
        });

        if (
          proposal.room_name !== room.name ||
          proposal.campus !== room.campus
        ) {
          throw new Error(
            "The room shown on this proposal does not match the room it books. Reject it and ask for a new submission."
          );
        }

        if (proposal.expected_attendees > room.capacity) {
          throw new Error(
            `Room "${room.name}" seats up to ${room.capacity} people, which cannot accommodate ${proposal.expected_attendees} attendees.`
          );
        }

        approvedMinutes = {
          start_minutes: startMinutes,
          end_minutes: endMinutes,
        };
      }

      tx.update(proposalRef, {
        ...approvedMinutes,
        status,
        rejection_reason: reason,
        reviewed_by: actor.uid,
        reviewed_at: new Date().toISOString(),
        ...buildAuditUpdateFields(actor.uid),
      });

      writeAuditLogInTransaction(tx, db, {
        collection: "activity_proposals",
        document_id: proposalId,
        action: status === "approved" ? "approve" : "reject",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { status, rejection_reason: reason },
      });
    });

    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: errorMessage(err, "Failed to update proposal status"),
    };
  }
}

export async function getPendingBookings(): Promise<{
  data: Booking[] | null;
  error: string | null;
}> {
  const res = await getPendingProposals();
  if (res.error || !res.data) {
    return { data: null, error: res.error };
  }
  return { data: res.data.map(mapProposalToBooking), error: null };
}

export async function updateBookingStatus(
  bookingId: string,
  status: "approved" | "rejected",
  rejectionReason?: string,
  expectedUpdatedAt?: string
): Promise<{ success: boolean; error: string | null }> {
  return reviewActivityProposal(
    bookingId,
    status,
    rejectionReason,
    expectedUpdatedAt
  );
}

// ---------------------------------------------------------------------------
// Timetable: view queries (Admin + SSE)
// ---------------------------------------------------------------------------

/**
 * Everything occupying rooms on one date: classes (weekly or date-specific),
 * approved activities, and pending requests (labelled so they can be styled).
 */
export async function getTimetableForDate(filters: {
  date: string;
  campus?: string;
}): Promise<{ data: TimetableSession[] | null; error: string | null }> {
  try {
    const auth = await requireActor(
      VIEWER_ROLES,
      "Forbidden: Only Admin or SSE can view the master timetable."
    );
    if (!auth.ok) return { data: null, error: auth.error };

    const date = typeof filters?.date === "string" ? filters.date.trim() : "";
    const dayOfWeek = getDayOfWeekFromDate(date);
    if (!dayOfWeek) {
      return { data: null, error: "Please provide a valid date (YYYY-MM-DD)." };
    }

    const { db } = auth;
    const schedules = db.collection(COLLECTIONS.CLASS_SCHEDULES);
    const [weeklySnap, datedSnap, proposalSnap] = await Promise.all([
      schedules.where("day_of_week", "==", dayOfWeek).get(),
      schedules.where("date", "==", date).get(),
      db
        .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
        .where("activity_date", "==", date)
        .get(),
    ]);

    // A date-specific class can match both queries, so de-duplicate by id.
    const classDocs = new Map(
      [...weeklySnap.docs, ...datedSnap.docs].map((doc) => [
        doc.id,
        { ...(doc.data() as ClassSchedule), id: doc.id },
      ])
    );
    const sessions: TimetableSession[] = [];

    for (const s of classesOnDate([...classDocs.values()], date)) {
      const { start, end } = getTimeWindow(s);
      sessions.push({
        id: s.id,
        source: "class_schedule",
        title: shortClassName(s.course_title),
        // Leave out placeholders such as "-" for no batch.
        subtitle: [
          s.course_code,
          /^[-–\s]*$/.test(s.batch) ? "" : s.batch,
          lecturerKey(s.lecturer_name) ? s.lecturer_name : "Lecturer TBA",
        ]
          .filter(Boolean)
          .join(" · "),
        campus: s.campus,
        room_id: s.room_id,
        room_name: s.room_name,
        start_time: s.start_time,
        end_time: s.end_time,
        start_minutes: start,
        end_minutes: end,
      });
    }

    for (const doc of proposalSnap.docs) {
      const p = doc.data() as ActivityProposal;
      if (p.status !== "approved" && p.status !== "pending") continue;

      const { start, end } = getTimeWindow(p);
      sessions.push({
        id: doc.id,
        source:
          p.status === "approved" ? "approved_proposal" : "pending_proposal",
        title: p.title,
        subtitle: p.club_name,
        campus: p.campus,
        room_id: p.room_id,
        room_name: p.room_name,
        start_time: p.start_time,
        end_time: p.end_time,
        start_minutes: start,
        end_minutes: end,
      });
    }

    return {
      data: sessions
        .filter((s) => !filters.campus || s.campus === filters.campus)
        .sort(
          (a, b) =>
            a.start_minutes - b.start_minutes ||
            a.room_name.localeCompare(b.room_name)
        ),
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch the timetable"),
    };
  }
}

/**
 * Every class schedule entry, including cancelled ones, for the management view.
 */
export async function getClassScheduleDirectory(filters?: {
  campus?: string;
  roomId?: string;
}): Promise<{ data: ClassSchedule[] | null; error: string | null }> {
  try {
    const auth = await requireActor(
      VIEWER_ROLES,
      "Forbidden: Only Admin or SSE can view the class schedule directory."
    );
    if (!auth.ok) return { data: null, error: auth.error };

    const snap = await auth.db.collection(COLLECTIONS.CLASS_SCHEDULES).get();
    const schedules = snap.docs
      .map((doc) => ({ ...doc.data(), id: doc.id }) as ClassSchedule)
      .filter((s) => !filters?.campus || s.campus === filters.campus)
      .filter((s) => !filters?.roomId || s.room_id === filters.roomId)
      .sort(
        (a, b) =>
          DAYS_OF_WEEK.indexOf(a.day_of_week) -
            DAYS_OF_WEEK.indexOf(b.day_of_week) ||
          getTimeWindow(a).start - getTimeWindow(b).start
      );

    return { data: schedules, error: null };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch class schedules"),
    };
  }
}

// ---------------------------------------------------------------------------
// Timetable: management (Admin only). Create and update live in schedules.ts.
// ---------------------------------------------------------------------------

/**
 * Cancel a class so its room slot becomes free. The record is kept.
 */
export async function cancelClassSchedule(
  scheduleId: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireTimetableEditor(
      "Forbidden: Only Admin or the class SSE can cancel class schedules."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(scheduleId)) {
      return { success: false, error: "Invalid class schedule ID." };
    }

    const { actor, db } = auth;
    const ref = db.collection(COLLECTIONS.CLASS_SCHEDULES).doc(scheduleId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("Class schedule not found.");

      const schedule = snap.data() as ClassSchedule;
      if (schedule.status === "cancelled") {
        throw new Error("This class has already been cancelled.");
      }
      // Cancelling a replacement brings the regular class back that day.
      if (schedule.date && schedule.replaces_class_ids?.length) {
        await assertReplacedClassesCanReturn(tx, db, {
          replacementId: scheduleId,
          classIds: schedule.replaces_class_ids,
          date: schedule.date,
        });
      }

      const audit = buildAuditUpdateFields(actor.uid);
      tx.update(ref, { status: "cancelled", ...audit });
      writeAuditLogInTransaction(tx, db, {
        collection: "class_schedules",
        document_id: scheduleId,
        action: "cancel",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: {
          room_id: schedule.room_id,
          course_code: schedule.course_code,
          day_of_week: schedule.day_of_week,
        },
        after_updated_at: audit.updated_at,
      });
    });

    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: errorMessage(err, "Failed to cancel class schedule"),
    };
  }
}

/**
 * Permanently remove a class entry. It must be cancelled first.
 */
export async function deleteClassSchedule(
  scheduleId: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(
      ADMIN_ROLES,
      "Forbidden: Only Admins can delete class schedules."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(scheduleId)) {
      return { success: false, error: "Invalid class schedule ID." };
    }

    const { actor, db } = auth;
    const ref = db.collection(COLLECTIONS.CLASS_SCHEDULES).doc(scheduleId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("Class schedule not found.");

      const schedule = snap.data() as ClassSchedule;
      if (schedule.status !== "cancelled") {
        throw new Error("Cancel this class before deleting it.");
      }

      tx.delete(ref);
      // The audit entry keeps a copy, since the record itself is gone.
      writeAuditLogInTransaction(tx, db, {
        collection: "class_schedules",
        document_id: scheduleId,
        action: "delete",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { ...schedule },
      });
    });

    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: errorMessage(err, "Failed to delete class schedule"),
    };
  }
}

/**
 * Stop a weekly class meeting on one date, freeing the room (a holiday, or an
 * activity that takes its place).
 */
export async function skipClassDate(
  scheduleId: string,
  date: string
): Promise<{ success: boolean; error: string | null }> {
  return changeSkippedDate(scheduleId, date, "skip");
}

/** Let a weekly class meet again on a skipped date, if the room is still free. */
export async function restoreClassDate(
  scheduleId: string,
  date: string
): Promise<{ success: boolean; error: string | null }> {
  return changeSkippedDate(scheduleId, date, "restore");
}

async function changeSkippedDate(
  scheduleId: string,
  date: string,
  change: "skip" | "restore"
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireTimetableEditor(
      "Forbidden: Only Admin or the class SSE can change class dates."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(scheduleId)) {
      return { success: false, error: "Invalid class schedule ID." };
    }
    if (!isCalendarDate(date)) {
      return { success: false, error: "Please provide a valid date (YYYY-MM-DD)." };
    }

    const { actor, db } = auth;
    const ref = db.collection(COLLECTIONS.CLASS_SCHEDULES).doc(scheduleId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error("Class schedule not found.");

      const schedule = snap.data() as ClassSchedule;
      if (schedule.date || schedule.status === "cancelled") {
        throw new Error("Only an active weekly class can skip single dates.");
      }

      const skipped = new Set(schedule.skipped_dates ?? []);
      if (change === "skip") {
        if (date < getTodayYangonDate()) {
          throw new Error("That date has already passed.");
        }
        if (
          getDayOfWeekFromDate(date) !== schedule.day_of_week ||
          !isWithinRange(schedule, date)
        ) {
          throw new Error(`This class does not meet on ${date}.`);
        }
        if (skipped.has(date)) {
          throw new Error("That date is already skipped.");
        }
        skipped.add(date);
      } else {
        if (!skipped.delete(date)) {
          throw new Error("That date is not skipped.");
        }
        if (date >= getTodayYangonDate()) {
          const { start, end } = getTimeWindow(schedule);
          const slot = {
            roomId: schedule.room_id,
            activityDate: date,
            startMinutes: start,
            endMinutes: end,
            excludeScheduleId: scheduleId,
          };
          await assertNoRoomOverlap(tx, db, slot);
          await assertLecturerFree(tx, db, schedule.lecturer_name, slot);
        }
      }

      const audit = buildAuditUpdateFields(actor.uid);
      tx.update(ref, { skipped_dates: [...skipped].sort(), ...audit });
      writeAuditLogInTransaction(tx, db, {
        collection: "class_schedules",
        document_id: scheduleId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { [change === "skip" ? "skipped_date" : "restored_date"]: date },
        after_updated_at: audit.updated_at,
      });
    });

    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: errorMessage(err, "Failed to change the class date"),
    };
  }
}

// ---------------------------------------------------------------------------
// Users: grant access (Admin only). Role and status changes are in profiles.ts.
// ---------------------------------------------------------------------------

/**
 * Give an account a profile and role. When no sign-in account uses the email,
 * one is created with the temporary password the Admin hands to its owner,
 * who must choose a new one at first sign-in. An existing account's password is
 * never changed here. A coordinator account needs a club, and each club has
 * one coordinator account.
 */
export async function grantUserAccess(payload: {
  email: string;
  full_name: string;
  role: UserRole;
  club_name?: string | null;
  temporary_password?: string;
}): Promise<{ success: boolean; error: string | null; created?: boolean }> {
  try {
    const auth = await requireActor(
      ADMIN_ROLES,
      "Forbidden: Only Admins can grant access."
    );
    if (!auth.ok) return { success: false, error: auth.error };

    const text = (value: unknown) =>
      typeof value === "string" ? value.trim() : "";
    const email = text(payload?.email).toLowerCase();
    const fullName = text(payload?.full_name);
    const clubName = text(payload?.club_name);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { success: false, error: "Please enter a valid email address." };
    }
    if (!fullName || fullName.length > 120) {
      return { success: false, error: "Full name must be 1 to 120 characters." };
    }
    if (clubName.length > 120) {
      return { success: false, error: "Club name must be 120 characters or fewer." };
    }
    if (!["coordinator", "sse", "admin"].includes(payload.role)) {
      return { success: false, error: "Please select a valid role." };
    }
    const password =
      typeof payload?.temporary_password === "string" ? payload.temporary_password : "";
    if (password && (password.length < 8 || password.length > 128)) {
      return {
        success: false,
        error: "The temporary password must be 8 to 128 characters.",
      };
    }

    const { actor, db } = auth;
    if (payload.role === "coordinator") {
      if (!clubName) {
        return { success: false, error: "A coordinator account needs its club's name." };
      }
      const owner = await findClubOwner(db, clubName);
      if (owner) return { success: false, error: clubTakenMessage(clubName, owner) };
    }

    const firebaseAuth = getFirebaseAdmin().auth;
    let uid: string;
    let created = false;
    try {
      uid = (await firebaseAuth.getUserByEmail(email)).uid;
      if (password) {
        return {
          success: false,
          error:
            "This email already has a sign-in account. Leave the temporary password empty to give it access; its password is not changed here.",
        };
      }
    } catch (err) {
      if ((err as { code?: string }).code !== "auth/user-not-found") throw err;
      if (!password) {
        return {
          success: false,
          error:
            "No sign-in account uses that email yet. Enter a temporary password to create one.",
        };
      }
      try {
        uid = (
          await firebaseAuth.createUser({ email, password, displayName: fullName })
        ).uid;
        created = true;
      } catch (createErr) {
        const code = (createErr as { code?: string }).code;
        return {
          success: false,
          error:
            code === "auth/invalid-password" || code === "auth/password-does-not-meet-requirements"
              ? "Firebase did not accept that password. Try a longer one."
              : code === "auth/email-already-exists"
                ? "That email was just registered. Try again without a password."
                : "The sign-in account could not be created.",
        };
      }
    }

    const ref = db.collection(COLLECTIONS.PROFILES).doc(uid);

    try {
      await db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) {
          throw new Error(
            "This account already has a profile. Change its role or status instead."
          );
        }
        const profile: Profile = {
          id: uid,
          email,
          full_name: fullName,
          role: payload.role,
          club_name: clubName || null,
          phone_number: null,
          is_active: true,
          // A new account's password came from the Admin: its owner replaces it at first sign-in.
          ...(created ? { must_change_password: true } : {}),
          ...buildAuditCreateFields(actor.uid),
        };
        tx.set(ref, profile);
        writeAuditLogInTransaction(tx, db, {
          collection: "profiles",
          document_id: uid,
          action: "create",
          actor_id: actor.uid,
          actor_role: actor.role,
          details: { role: payload.role },
        });
      });

    } catch (err) {
      // Do not leave behind a sign-in account with no profile.
      if (created) await firebaseAuth.deleteUser(uid).catch(() => undefined);
      throw err;
    }

    return { success: true, error: null, created };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to grant access") };
  }
}

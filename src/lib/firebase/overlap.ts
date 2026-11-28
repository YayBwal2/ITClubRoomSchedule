import type {
  Firestore,
  QueryDocumentSnapshot,
  Transaction,
} from "firebase-admin/firestore";
import {
  ActivityProposal,
  AuditLog,
  ClassSchedule,
  DayOfWeek,
  Room,
  UserRole,
} from "@/types/database";
import {
  COLLECTIONS,
  getDayOfWeekFromDate,
  getTimeWindow,
  getTodayYangonDate,
  hasTimeOverlap,
} from "@/lib/firebase/collections";

export interface OverlapCheckInput {
  roomId: string;
  startMinutes: number;
  endMinutes: number;
  /** Required for single-date events/proposals or date-bound schedules */
  activityDate?: string;
  /** Optional explicit day_of_week for recurring class schedules */
  dayOfWeek?: DayOfWeek;
  /** Exclude current doc id when approving or editing an existing proposal */
  excludeProposalId?: string;
  /** Exclude current doc id when editing an existing class schedule */
  excludeScheduleId?: string;
}

function assertNoClassScheduleOverlap(
  docs: QueryDocumentSnapshot[],
  input: OverlapCheckInput
): void {
  const today = getTodayYangonDate();
  for (const doc of docs) {
    if (doc.id === input.excludeScheduleId) continue;
    const existing = doc.data() as ClassSchedule;
    if (existing.status === "cancelled") continue;

    // Skip date-scoped schedules that belong to a different calendar date
    if (existing.date && input.activityDate && existing.date !== input.activityDate) {
      continue;
    }
    // A weekly class cannot clash with a one-off class that is already over
    if (!input.activityDate && existing.date && existing.date < today) continue;

    const { start: existingStart, end: existingEnd } = getTimeWindow(existing);

    if (
      existingStart >= 0 &&
      existingEnd > existingStart &&
      hasTimeOverlap(input.startMinutes, input.endMinutes, existingStart, existingEnd)
    ) {
      throw new Error(
        `Room "${existing.room_name}" has a scheduled class "${existing.course_title}" (${existing.batch}) from ${existing.start_time} - ${existing.end_time}. Please choose another time slot or room.`
      );
    }
  }
}

/**
 * Atomically verify inside a Firestore transaction that:
 * 1. The target room exists and is "active" (not in maintenance).
 * 2. No approved `activity_proposals` overlap on that room & date. A weekly
 *    class (no `activityDate`) is checked against every upcoming approved
 *    activity that falls on its weekday.
 * 3. No active `class_schedules` overlap on that room & date/day_of_week.
 */
export async function assertNoRoomOverlap(
  tx: Transaction,
  db: Firestore,
  input: OverlapCheckInput
): Promise<Room> {
  if (
    !Number.isInteger(input.startMinutes) ||
    !Number.isInteger(input.endMinutes) ||
    input.startMinutes < 0 ||
    input.endMinutes > 1440 ||
    input.endMinutes <= input.startMinutes
  ) {
    throw new Error("Invalid time slot: end time must be after start time.");
  }

  const roomRef = db.collection(COLLECTIONS.ROOMS).doc(input.roomId);
  const roomSnap = await tx.get(roomRef);
  if (!roomSnap.exists) {
    throw new Error("Selected room does not exist.");
  }

  const room = { id: roomSnap.id, ...roomSnap.data() } as Room;
  if (room.status !== "active") {
    throw new Error(`Room "${room.name}" is currently under maintenance.`);
  }

  const targetDayOfWeek =
    input.dayOfWeek ||
    (input.activityDate ? getDayOfWeekFromDate(input.activityDate) : null);

  // 1. Check approved activity proposals: on the specific date, or for a weekly
  //    class on every upcoming date that shares its weekday
  if (input.activityDate || targetDayOfWeek) {
    let proposalQuery = db
      .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
      .where("room_id", "==", input.roomId)
      .where("status", "==", "approved");
    if (input.activityDate) {
      proposalQuery = proposalQuery.where("activity_date", "==", input.activityDate);
    }

    const proposalSnaps = await tx.get(proposalQuery);
    const today = getTodayYangonDate();

    for (const doc of proposalSnaps.docs) {
      if (doc.id === input.excludeProposalId) continue;
      const existing = doc.data() as ActivityProposal;
      if (
        !input.activityDate &&
        (existing.activity_date < today ||
          getDayOfWeekFromDate(existing.activity_date) !== targetDayOfWeek)
      ) {
        continue;
      }
      const { start: existingStart, end: existingEnd } = getTimeWindow(existing);

      if (
        existingStart >= 0 &&
        existingEnd > existingStart &&
        hasTimeOverlap(input.startMinutes, input.endMinutes, existingStart, existingEnd)
      ) {
        throw new Error(
          `Room "${room.name}" is already booked for "${existing.title}" (${existing.club_name}) from ${existing.start_time} - ${existing.end_time} on ${existing.activity_date}. Please pick another time slot or room.`
        );
      }
    }
  }

  // 2. Check recurring (day_of_week) and date-specific class schedules
  const scheduleQueries = [];
  if (targetDayOfWeek) {
    scheduleQueries.push(
      tx.get(
        db
          .collection(COLLECTIONS.CLASS_SCHEDULES)
          .where("room_id", "==", input.roomId)
          .where("day_of_week", "==", targetDayOfWeek)
      )
    );
  }
  if (input.activityDate) {
    scheduleQueries.push(
      tx.get(
        db
          .collection(COLLECTIONS.CLASS_SCHEDULES)
          .where("room_id", "==", input.roomId)
          .where("date", "==", input.activityDate)
      )
    );
  }

  const scheduleSnaps = await Promise.all(scheduleQueries);
  for (const snap of scheduleSnaps) {
    assertNoClassScheduleOverlap(snap.docs, input);
  }

  return room;
}

/**
 * Record an immutable audit entry inside an active Firestore transaction.
 */
export function writeAuditLogInTransaction(
  tx: Transaction,
  db: Firestore,
  entry: Omit<AuditLog, "id" | "created_at">
): void {
  const logRef = db.collection(COLLECTIONS.AUDIT_LOGS).doc();
  const payload: Omit<AuditLog, "id"> = {
    ...entry,
    created_at: new Date().toISOString(),
  };
  tx.set(logRef, payload);
}

export function hasRequiredRole(
  role: UserRole,
  allowedRoles: readonly UserRole[]
): boolean {
  return allowedRoles.includes(role);
}

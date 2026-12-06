import type { Firestore, Transaction } from "firebase-admin/firestore";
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
import {
  classesOnDate,
  findClassClash,
  isWithinRange,
  missedDates,
  occursOn,
  weeklyClassesShareADate,
} from "@/lib/class-dates";
import { lecturerKey } from "@/lib/class-periods";

export interface OverlapCheckInput {
  roomId: string;
  startMinutes: number;
  endMinutes: number;
  /** The date of a one-off booking. Leave empty to check a weekly class. */
  activityDate?: string;
  /** Weekday of a weekly class */
  dayOfWeek?: DayOfWeek;
  /** Date range of a weekly class */
  startDate?: string;
  endDate?: string;
  /** Dates a weekly class does not meet */
  skippedDates?: string[];
  /** Weekly classes that this one-off class replaces on its date */
  replacesClassIds?: string[];
  /** Exclude current doc id when approving or editing an existing proposal */
  excludeProposalId?: string;
  /** Exclude current doc id when editing an existing class schedule */
  excludeScheduleId?: string;
  /** Other classes to disregard, such as a replacement being removed */
  excludeClassIds?: string[];
  /** Check clashes even if the room is under maintenance */
  allowClosedRoom?: boolean;
  /** Also refuse a time that another request is waiting on */
  holdPending?: boolean;
  /** For coordinators: say a room is busy without saying who is using it */
  discreet?: boolean;
}

type StoredClass = ClassSchedule & { id: string };

function timesClash(
  input: OverlapCheckInput,
  existing: Parameters<typeof getTimeWindow>[0]
): boolean {
  const { start, end } = getTimeWindow(existing);
  return (
    start >= 0 &&
    end > start &&
    hasTimeOverlap(input.startMinutes, input.endMinutes, start, end)
  );
}

function classClash(existing: ClassSchedule): Error {
  const when = existing.date
    ? ` on ${existing.date}`
    : existing.start_date || existing.end_date
      ? ` (${existing.start_date ?? "any date"} to ${existing.end_date ?? "no end"})`
      : "";
  return new Error(
    `Room "${existing.room_name}" has a scheduled class "${existing.course_title}" (${existing.batch}) from ${existing.start_time} - ${existing.end_time}${when}. Please choose another time slot or room, or skip or replace that class for the day.`
  );
}

function activityClash(room: Room, existing: ActivityProposal): Error {
  return new Error(
    `Room "${room.name}" is already booked for "${existing.title}" (${existing.club_name}) from ${existing.start_time} - ${existing.end_time} on ${existing.activity_date}. Please pick another time slot or room.`
  );
}

/**
 * Atomically verify inside a Firestore transaction that the room exists, is
 * open, and is free:
 * - For a date (`activityDate`): no approved activity and no class that really
 *   meets that day overlaps.
 * - For a weekly class: the same, on every date from today on which the class
 *   would meet, within its date range and apart from the dates it misses.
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
  if (room.status !== "active" && !input.allowClosedRoom) {
    throw new Error(`Room "${room.name}" is currently under maintenance.`);
  }

  const date = input.activityDate;
  const day = date ? getDayOfWeekFromDate(date) : input.dayOfWeek;
  if (!day) return room;

  const requests = db
    .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
    .where("room_id", "==", input.roomId);
  const proposals = requests.where("status", "==", "approved");
  const classes = db
    .collection(COLLECTIONS.CLASS_SCHEDULES)
    .where("room_id", "==", input.roomId);

  const holding = Boolean(date && input.holdPending);
  const [proposalSnap, ...classSnaps] = await Promise.all([
    tx.get(
      holding
        ? requests.where("activity_date", "==", date!)
        : date
          ? proposals.where("activity_date", "==", date)
          : proposals
    ),
    tx.get(classes.where("day_of_week", "==", day)),
    ...(date ? [tx.get(classes.where("date", "==", date))] : []),
  ]);

  // A one-off class can match both class queries, so de-duplicate by id.
  const ignored = new Set(input.excludeClassIds ?? []);
  if (input.excludeScheduleId) ignored.add(input.excludeScheduleId);
  const others = new Map<string, StoredClass>();
  for (const doc of classSnaps.flatMap((snap) => snap.docs)) {
    if (ignored.has(doc.id)) continue;
    others.set(doc.id, { ...(doc.data() as ClassSchedule), id: doc.id });
  }
  const found = proposalSnap.docs
    .filter((doc) => doc.id !== input.excludeProposalId)
    .map((doc) => doc.data() as ActivityProposal);
  const activities = found.filter((p) => p.status === "approved");
  const unavailable = () =>
    new Error(
      `Room "${room.name}" is unavailable at that time. Please pick another time or room.`
    );

  if (date) {
    const activity = activities.find((p) => timesClash(input, p));
    if (activity) {
      throw input.discreet ? unavailable() : activityClash(room, activity);
    }

    const replaced = new Set(input.replacesClassIds ?? []);
    const lesson = classesOnDate([...others.values()], date).find(
      (c) => !replaced.has(c.id) && timesClash(input, c)
    );
    if (lesson) throw input.discreet ? unavailable() : classClash(lesson);

    if (
      holding &&
      found.some((p) => p.status === "pending" && timesClash(input, p))
    ) {
      throw new Error(
        `Room "${room.name}" has already been requested for that time and is waiting for an answer. Please pick another time or room.`
      );
    }
    return room;
  }

  const today = getTodayYangonDate();
  const range = { start_date: input.startDate, end_date: input.endDate };
  const missed = missedDates(
    { id: input.excludeScheduleId, skipped_dates: input.skippedDates },
    [...others.values()]
  );
  const meetsOn = (when: string) =>
    when >= today && isWithinRange(range, when) && !missed.has(when);

  const activity = activities.find(
    (p) =>
      getDayOfWeekFromDate(p.activity_date) === day &&
      meetsOn(p.activity_date) &&
      timesClash(input, p)
  );
  if (activity) throw activityClash(room, activity);

  for (const other of others.values()) {
    if (other.status === "cancelled" || !timesClash(input, other)) continue;
    const clashes = other.date
      ? meetsOn(other.date)
      : weeklyClassesShareADate(
          day,
          { ...range, missed },
          { ...other, missed: missedDates(other, [...others.values()]) },
          today
        );
    if (clashes) throw classClash(other);
  }

  return room;
}

/**
 * Verify inside a transaction that the teacher has no other class at that time,
 * in any room. Takes the same slot as assertNoRoomOverlap.
 */
export async function assertLecturerFree(
  tx: Transaction,
  db: Firestore,
  lecturer: string,
  input: OverlapCheckInput
): Promise<void> {
  const key = lecturerKey(lecturer);
  const date = input.activityDate;
  const day = date ? getDayOfWeekFromDate(date) : input.dayOfWeek;
  if (!key || !day) return;

  const classes = db.collection(COLLECTIONS.CLASS_SCHEDULES);
  const snaps = await Promise.all([
    tx.get(classes.where("day_of_week", "==", day)),
    ...(date ? [tx.get(classes.where("date", "==", date))] : []),
  ]);
  const ignored = new Set(input.excludeClassIds ?? []);
  if (input.excludeScheduleId) ignored.add(input.excludeScheduleId);
  // Every class of that day, because a replacement decides who is not teaching.
  const sameDay = new Map<string, StoredClass>();
  for (const doc of snaps.flatMap((snap) => snap.docs)) {
    if (ignored.has(doc.id)) continue;
    sameDay.set(doc.id, { ...(doc.data() as ClassSchedule), id: doc.id });
  }

  const clash = findClassClash(
    {
      id: input.excludeScheduleId,
      date,
      day,
      start_date: input.startDate,
      end_date: input.endDate,
      skipped_dates: input.skippedDates,
      replaces: input.replacesClassIds,
      startMinutes: input.startMinutes,
      endMinutes: input.endMinutes,
    },
    [...sameDay.values()],
    getTodayYangonDate(),
    (other) => lecturerKey(other.lecturer_name) === key
  );
  if (clash) {
    const when = clash.date ? ` on ${clash.date}` : ` on ${clash.day_of_week}s`;
    throw new Error(
      `${clash.lecturer_name} is already teaching "${clash.course_title}" (${clash.batch}) in ${clash.room_name}, ${clash.campus} from ${clash.start_time} - ${clash.end_time}${when}. Choose another time or lecturer.`
    );
  }
}

/**
 * Before a one-off class stops replacing weekly classes (cancelled or moved),
 * make sure each of them can meet again on that date. `replacementId` is left
 * out of the check; pass `stillThere: false` when it is going away entirely.
 */
export async function assertReplacedClassesCanReturn(
  tx: Transaction,
  db: Firestore,
  params: {
    replacementId: string;
    classIds: string[];
    date: string;
    stillThere?: { roomId: string; start: number; end: number; title: string };
  }
): Promise<void> {
  if (params.date < getTodayYangonDate()) return;

  for (const classId of params.classIds) {
    const snap = await tx.get(
      db.collection(COLLECTIONS.CLASS_SCHEDULES).doc(classId)
    );
    if (!snap.exists) continue;
    const weekly = { ...(snap.data() as ClassSchedule), id: classId };
    if (!occursOn(weekly, params.date)) continue;
    const { start, end } = getTimeWindow(weekly);

    const moved = params.stillThere;
    if (
      moved &&
      moved.roomId === weekly.room_id &&
      hasTimeOverlap(start, end, moved.start, moved.end)
    ) {
      throw new Error(
        `"${weekly.course_title}" would meet again on ${params.date} and clash with "${moved.title}". Keep it replaced, or skip that date for the class first.`
      );
    }

    try {
      const slot: OverlapCheckInput = {
        roomId: weekly.room_id,
        activityDate: params.date,
        startMinutes: start,
        endMinutes: end,
        excludeScheduleId: classId,
        excludeClassIds: [params.replacementId],
        allowClosedRoom: true,
      };
      await assertNoRoomOverlap(tx, db, slot);
      await assertLecturerFree(tx, db, weekly.lecturer_name, slot);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "";
      throw new Error(
        `"${weekly.course_title}" cannot return on ${params.date}. ${reason} Cancel that booking, or skip that date for the class first.`
      );
    }
  }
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

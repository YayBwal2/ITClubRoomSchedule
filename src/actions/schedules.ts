"use server";

import { FieldValue } from "firebase-admin/firestore";
import {
  COLLECTIONS,
  buildAuditCreateFields,
  buildAuditUpdateFields,
  getDayOfWeekFromDate,
  getTimeWindow,
  isCalendarDate,
  isDocumentId,
  parseTimeToMinutes,
} from "@/lib/firebase/collections";
import { errorMessage, requireActor } from "@/lib/firebase/action-helpers";
import {
  assertNoRoomOverlap,
  writeAuditLogInTransaction,
} from "@/lib/firebase/overlap";
import {
  ClassSchedule,
  DayOfWeek,
  Room,
  ScheduleStatus,
} from "@/types/database";

type ScheduleFields = Pick<
  ClassSchedule,
  | "room_id"
  | "course_code"
  | "course_title"
  | "lecturer_name"
  | "batch"
  | "day_of_week"
  | "date"
  | "start_time"
  | "end_time"
  | "status"
>;

const MAX_TEXT_LENGTH = 120;
const TEXT_FIELDS = [
  "course_code",
  "course_title",
  "lecturer_name",
  "batch",
] as const;
const TIME_FIELDS = ["start_time", "end_time"] as const;
const REQUIRED_FIELDS = [
  "room_id",
  "day_of_week",
  ...TEXT_FIELDS,
  ...TIME_FIELDS,
] as const;
const SCHEDULE_STATUSES: readonly ScheduleStatus[] = ["active", "cancelled"];
const DAYS_OF_WEEK: readonly DayOfWeek[] = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/**
 * Copy only known class fields out of client input, validating each one.
 * Unknown keys are dropped. Campus, room name and minute values are never taken
 * from the client: they are derived from the room and the time strings.
 * An empty or null `date` becomes "", meaning "repeat weekly".
 */
function parseScheduleFields(
  input: unknown,
  { requireAll }: { requireAll: boolean }
):
  | { ok: true; value: Partial<ScheduleFields> }
  | { ok: false; error: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "Class details are required." };
  }

  const raw = input as Record<string, unknown>;
  const value: Record<string, unknown> = {};

  if (requireAll) {
    const missing = REQUIRED_FIELDS.find((field) => raw[field] === undefined);
    if (missing) {
      return { ok: false, error: `Class field "${missing}" is required.` };
    }
  }

  if (raw.room_id !== undefined) {
    if (!isDocumentId(raw.room_id)) {
      return { ok: false, error: "Please select a valid room." };
    }
    value.room_id = raw.room_id;
  }

  for (const field of TEXT_FIELDS) {
    if (raw[field] === undefined) continue;
    const text = typeof raw[field] === "string" ? raw[field].trim() : "";
    if (!text || text.length > MAX_TEXT_LENGTH) {
      return {
        ok: false,
        error: `Class field "${field}" must be 1 to ${MAX_TEXT_LENGTH} characters.`,
      };
    }
    value[field] = text;
  }

  for (const field of TIME_FIELDS) {
    if (raw[field] === undefined) continue;
    const text = typeof raw[field] === "string" ? raw[field].trim() : "";
    if (parseTimeToMinutes(text) < 0) {
      return {
        ok: false,
        error: `Class field "${field}" must be a time such as "14:30" or "02:30 PM".`,
      };
    }
    value[field] = text;
  }

  if (raw.day_of_week !== undefined) {
    if (!DAYS_OF_WEEK.includes(raw.day_of_week as DayOfWeek)) {
      return { ok: false, error: "Please select a valid day of the week." };
    }
    value.day_of_week = raw.day_of_week;
  }

  if (raw.date !== undefined) {
    const date = raw.date === null ? "" : raw.date;
    if (typeof date !== "string" || (date && !isCalendarDate(date))) {
      return { ok: false, error: "Class date must be a valid YYYY-MM-DD date." };
    }
    value.date = date;
  }

  if (raw.status !== undefined) {
    if (!SCHEDULE_STATUSES.includes(raw.status as ScheduleStatus)) {
      return { ok: false, error: 'Class status must be "active" or "cancelled".' };
    }
    value.status = raw.status;
  }

  return { ok: true, value: value as Partial<ScheduleFields> };
}

/** A date-specific class must fall on the weekday it is filed under. */
function dayMismatchMessage(date: string, day: DayOfWeek): string {
  return `${date} is a ${getDayOfWeekFromDate(date)}, not a ${day}.`;
}

export async function getClassSchedules(filters?: {
  campus?: string;
  dayOfWeek?: DayOfWeek;
}): Promise<{ data: ClassSchedule[] | null; error: string | null }> {
  try {
    const auth = await requireActor();
    if (!auth.ok) return { data: null, error: auth.error };

    let query: FirebaseFirestore.Query = auth.db.collection(
      COLLECTIONS.CLASS_SCHEDULES
    );

    if (filters?.campus) query = query.where("campus", "==", filters.campus);
    if (filters?.dayOfWeek) query = query.where("day_of_week", "==", filters.dayOfWeek);

    const snap = await query.orderBy("start_minutes", "asc").get();
    const schedules = snap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }) as ClassSchedule)
      .filter((s) => s.status !== "cancelled");

    return { data: schedules, error: null };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch class schedules"),
    };
  }
}

export async function createClassSchedule(
  payload: Omit<
    ClassSchedule,
    "id" | "created_at" | "updated_at" | "created_by" | "updated_by"
  >
): Promise<{ success: boolean; error: string | null; data?: ClassSchedule }> {
  try {
    const auth = await requireActor(
      ["admin"],
      "Forbidden: Only Admins can create class schedules."
    );
    if (!auth.ok) return { success: false, error: auth.error };

    const parsed = parseScheduleFields(payload, { requireAll: true });
    if (!parsed.ok) return { success: false, error: parsed.error };
    const { date, status, ...fields } = parsed.value as ScheduleFields;

    if (date && getDayOfWeekFromDate(date) !== fields.day_of_week) {
      return {
        success: false,
        error: dayMismatchMessage(date, fields.day_of_week),
      };
    }

    const { actor, db } = auth;
    const startMinutes = parseTimeToMinutes(fields.start_time);
    const endMinutes = parseTimeToMinutes(fields.end_time);

    const docRef = db.collection(COLLECTIONS.CLASS_SCHEDULES).doc();
    const created = await db.runTransaction(async (tx) => {
      const room = await assertNoRoomOverlap(tx, db, {
        roomId: fields.room_id,
        dayOfWeek: fields.day_of_week,
        activityDate: date || undefined,
        startMinutes,
        endMinutes,
      });

      const schedule: ClassSchedule = {
        ...fields,
        ...(date ? { date } : {}),
        id: docRef.id,
        campus: room.campus,
        room_name: room.name,
        start_minutes: startMinutes,
        end_minutes: endMinutes,
        status: status ?? "active",
        ...buildAuditCreateFields(actor.uid),
      };

      tx.set(docRef, schedule);
      writeAuditLogInTransaction(tx, db, {
        collection: "class_schedules",
        document_id: docRef.id,
        action: "create",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: {
          room_id: schedule.room_id,
          course_code: schedule.course_code,
          day_of_week: schedule.day_of_week,
        },
      });

      return schedule;
    });

    return { success: true, error: null, data: created };
  } catch (err) {
    return {
      success: false,
      error: errorMessage(err, "Failed to create class schedule"),
    };
  }
}

/**
 * Update a class. Room availability is re-checked when the room, day, date or
 * time changes, or when a cancelled class is reactivated. Send `date: ""` to
 * turn a one-off class into a weekly one.
 */
export async function updateClassSchedule(
  scheduleId: string,
  payload: Partial<Omit<ClassSchedule, "id" | "created_at" | "created_by">>
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(
      ["admin"],
      "Forbidden: Only Admins can update class schedules."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(scheduleId)) {
      return { success: false, error: "Invalid class schedule ID." };
    }

    const parsed = parseScheduleFields(payload, { requireAll: false });
    if (!parsed.ok) return { success: false, error: parsed.error };
    const changes = parsed.value;
    if (Object.keys(changes).length === 0) {
      return { success: false, error: "No class changes were provided." };
    }

    const { actor, db } = auth;
    const docRef = db.collection(COLLECTIONS.CLASS_SCHEDULES).doc(scheduleId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) throw new Error("Class schedule not found.");

      const current = snap.data() as ClassSchedule;
      const nextStatus = changes.status ?? current.status ?? "active";
      const nextRoomId = changes.room_id ?? current.room_id;
      const nextDate = (changes.date ?? current.date) || "";
      let nextDay = changes.day_of_week ?? current.day_of_week;

      if (nextDate) {
        const dateDay = getDayOfWeekFromDate(nextDate)!;
        if (changes.day_of_week && changes.day_of_week !== dateDay) {
          throw new Error(dayMismatchMessage(nextDate, changes.day_of_week));
        }
        nextDay = dateDay;
      }

      const { start: currentStart, end: currentEnd } = getTimeWindow(current);
      const nextStart = changes.start_time
        ? parseTimeToMinutes(changes.start_time)
        : currentStart;
      const nextEnd = changes.end_time
        ? parseTimeToMinutes(changes.end_time)
        : currentEnd;

      if ((changes.start_time || changes.end_time) && nextEnd <= nextStart) {
        throw new Error("Invalid time slot: end time must be after start time.");
      }

      const slotChanged =
        current.status === "cancelled" ||
        nextRoomId !== current.room_id ||
        nextDay !== current.day_of_week ||
        nextDate !== (current.date || "") ||
        nextStart !== currentStart ||
        nextEnd !== currentEnd;

      let room: Room | undefined;
      if (nextStatus !== "cancelled" && slotChanged) {
        room = await assertNoRoomOverlap(tx, db, {
          roomId: nextRoomId,
          dayOfWeek: nextDay,
          activityDate: nextDate || undefined,
          startMinutes: nextStart,
          endMinutes: nextEnd,
          excludeScheduleId: scheduleId,
        });
      } else {
        const roomSnap = await tx.get(
          db.collection(COLLECTIONS.ROOMS).doc(nextRoomId)
        );
        room = roomSnap.data() as Room | undefined;
        if (!room && nextRoomId !== current.room_id) {
          throw new Error("Selected room does not exist.");
        }
      }

      tx.update(docRef, {
        ...changes,
        ...(changes.date === "" ? { date: FieldValue.delete() } : {}),
        // Keep the copied room details in step with the room itself.
        ...(room ? { room_name: room.name, campus: room.campus } : {}),
        day_of_week: nextDay,
        start_minutes: nextStart,
        end_minutes: nextEnd,
        ...buildAuditUpdateFields(actor.uid),
      });

      writeAuditLogInTransaction(tx, db, {
        collection: "class_schedules",
        document_id: scheduleId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { changes },
      });
    });

    return { success: true, error: null };
  } catch (err) {
    return {
      success: false,
      error: errorMessage(err, "Failed to update class schedule"),
    };
  }
}

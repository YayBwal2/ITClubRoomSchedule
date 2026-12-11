"use server";

import {
  FieldValue,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { addDays, occursOn } from "@/lib/class-dates";
import {
  COLLECTIONS,
  buildAuditCreateFields,
  buildAuditUpdateFields,
  getDayOfWeekFromDate,
  getTimeWindow,
  hasTimeOverlap,
  isCalendarDate,
  isDocumentId,
  parseTimeToMinutes,
} from "@/lib/firebase/collections";
import {
  errorMessage,
  requireActor,
  requireTimetableEditor,
} from "@/lib/firebase/action-helpers";
import { lecturerKey } from "@/lib/class-periods";
import {
  assertLecturerFree,
  assertNoRoomOverlap,
  assertReplacedClassesCanReturn,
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
  | "start_date"
  | "end_date"
  | "start_time"
  | "end_time"
  | "status"
> & {
  /** One-off class: take the place of the weekly class(es) in that slot */
  replace_regular?: boolean;
};

/** Fields a client may send. Skipped and replaced classes are set by the server. */
type ScheduleInput = Omit<
  ClassSchedule,
  | "id"
  | "created_at"
  | "updated_at"
  | "created_by"
  | "updated_by"
  | "skipped_dates"
  | "replaces_class_ids"
> & { replace_regular?: boolean };

const MAX_TEXT_LENGTH = 120;
const TEXT_FIELDS = [
  "course_code",
  "course_title",
  "lecturer_name",
  "batch",
] as const;
const TIME_FIELDS = ["start_time", "end_time"] as const;
const DATE_FIELDS = [
  { key: "date", label: "Class date" },
  { key: "start_date", label: "Start date" },
  { key: "end_date", label: "End date" },
] as const;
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
 * An empty or null date field becomes "", meaning "not set" (an empty `date`
 * means the class repeats weekly).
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

  for (const { key, label } of DATE_FIELDS) {
    if (raw[key] === undefined) continue;
    const date = raw[key] === null ? "" : raw[key];
    if (typeof date !== "string" || (date && !isCalendarDate(date))) {
      return { ok: false, error: `${label} must be a valid YYYY-MM-DD date.` };
    }
    value[key] = date;
  }

  if (raw.replace_regular !== undefined) {
    if (typeof raw.replace_regular !== "boolean") {
      return { ok: false, error: '"Replace regular class" must be true or false.' };
    }
    value.replace_regular = raw.replace_regular;
  }

  if (raw.status !== undefined) {
    if (!SCHEDULE_STATUSES.includes(raw.status as ScheduleStatus)) {
      return { ok: false, error: 'Class status must be "active" or "cancelled".' };
    }
    value.status = raw.status;
  }

  return { ok: true, value: value as Partial<ScheduleFields> };
}

/** Problem with a weekly class's date range, or null when it is usable. */
function rangeProblem(
  day: DayOfWeek,
  startDate: string,
  endDate: string
): string | null {
  if (!startDate || !endDate) return null;
  if (endDate < startDate) return "End date must be on or after the start date.";
  for (let i = 0, date = startDate; i < 7 && date <= endDate; i += 1) {
    if (getDayOfWeekFromDate(date) === day) return null;
    date = addDays(date, 1);
  }
  return `No ${day} falls between ${startDate} and ${endDate}.`;
}

/**
 * Weekly classes meeting in this room on `date` whose time overlaps: the ones a
 * replacement for that slot takes over.
 */
async function findRegularClasses(
  tx: Transaction,
  db: Firestore,
  slot: { roomId: string; date: string; start: number; end: number; selfId: string }
): Promise<string[]> {
  const snap = await tx.get(
    db
      .collection(COLLECTIONS.CLASS_SCHEDULES)
      .where("room_id", "==", slot.roomId)
      .where("day_of_week", "==", getDayOfWeekFromDate(slot.date))
  );
  const ids = snap.docs
    .map((doc) => ({ ...(doc.data() as ClassSchedule), id: doc.id }))
    .filter((item) => {
      if (item.id === slot.selfId || item.date) return false;
      const { start, end } = getTimeWindow(item);
      return occursOn(item, slot.date) && hasTimeOverlap(slot.start, slot.end, start, end);
    })
    .map((item) => item.id);

  if (ids.length === 0) {
    throw new Error(
      `No regular class meets in this room at that time on ${slot.date}, so there is nothing to replace.`
    );
  }
  return ids;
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
  payload: ScheduleInput
): Promise<{ success: boolean; error: string | null; data?: ClassSchedule }> {
  try {
    const auth = await requireTimetableEditor(
      "Forbidden: Only Admin or the class SSE can create class schedules."
    );
    if (!auth.ok) return { success: false, error: auth.error };

    const parsed = parseScheduleFields(payload, { requireAll: true });
    if (!parsed.ok) return { success: false, error: parsed.error };
    const {
      date,
      start_date: startDate,
      end_date: endDate,
      replace_regular: replaceRegular,
      status,
      ...fields
    } = parsed.value as ScheduleFields;

    if (date && getDayOfWeekFromDate(date) !== fields.day_of_week) {
      return {
        success: false,
        error: dayMismatchMessage(date, fields.day_of_week),
      };
    }
    if (date && (startDate || endDate)) {
      return {
        success: false,
        error: "A one-off class has a single date, not a start and end date.",
      };
    }
    if (!date && replaceRegular) {
      return {
        success: false,
        error: "Choose the date on which this class replaces the regular one.",
      };
    }
    const problem = rangeProblem(fields.day_of_week, startDate ?? "", endDate ?? "");
    if (problem) return { success: false, error: problem };

    const { actor, db } = auth;
    const startMinutes = parseTimeToMinutes(fields.start_time);
    const endMinutes = parseTimeToMinutes(fields.end_time);

    const docRef = db.collection(COLLECTIONS.CLASS_SCHEDULES).doc();
    const created = await db.runTransaction(async (tx) => {
      const replaces =
        date && replaceRegular
          ? await findRegularClasses(tx, db, {
              roomId: fields.room_id,
              date,
              start: startMinutes,
              end: endMinutes,
              selfId: docRef.id,
            })
          : [];

      const slot = {
        roomId: fields.room_id,
        dayOfWeek: fields.day_of_week,
        activityDate: date || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        replacesClassIds: replaces,
        startMinutes,
        endMinutes,
      };
      const room = await assertNoRoomOverlap(tx, db, slot);
      await assertLecturerFree(tx, db, fields.lecturer_name, slot);

      const schedule: ClassSchedule = {
        ...fields,
        ...(date ? { date } : {}),
        ...(startDate ? { start_date: startDate } : {}),
        ...(endDate ? { end_date: endDate } : {}),
        ...(replaces.length > 0 ? { replaces_class_ids: replaces } : {}),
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
          replaces_class_ids: replaces,
        },
        after_updated_at: schedule.updated_at,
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
 * Update a class. Room availability is re-checked when the room, day, dates or
 * time change, or when a cancelled class is reactivated. Send `date: ""` to
 * turn a one-off class into a weekly one. `replace_regular` sets whether a
 * one-off class replaces the weekly class in its slot; when omitted, an
 * existing replacement is kept while the room and date stay the same.
 */
export async function updateClassSchedule(
  scheduleId: string,
  payload: Partial<ScheduleInput>
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireTimetableEditor(
      "Forbidden: Only Admin or the class SSE can update class schedules."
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

      // A weekly class keeps a date range; a one-off class never has one.
      const nextStartDate = nextDate
        ? ""
        : (changes.start_date ?? current.start_date) || "";
      const nextEndDate = nextDate
        ? ""
        : (changes.end_date ?? current.end_date) || "";
      if (nextDate && (changes.start_date || changes.end_date)) {
        throw new Error(
          "A one-off class has a single date, not a start and end date."
        );
      }
      if (!nextDate && changes.replace_regular) {
        throw new Error(
          "Choose the date on which this class replaces the regular one."
        );
      }
      const rangeChanged =
        nextStartDate !== (current.start_date || "") ||
        nextEndDate !== (current.end_date || "");
      if (rangeChanged || nextDay !== current.day_of_week) {
        const problem = rangeProblem(nextDay, nextStartDate, nextEndDate);
        if (problem) throw new Error(problem);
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

      const samePlace =
        nextRoomId === current.room_id && nextDate === (current.date || "");
      const oldReplaces =
        current.status === "cancelled" ? [] : (current.replaces_class_ids ?? []);
      let nextReplaces: string[] = [];
      if (nextDate && nextStatus !== "cancelled") {
        if (changes.replace_regular === true) {
          nextReplaces =
            samePlace && oldReplaces.length > 0 &&
            nextStart === currentStart && nextEnd === currentEnd
              ? oldReplaces
              : await findRegularClasses(tx, db, {
                  roomId: nextRoomId,
                  date: nextDate,
                  start: nextStart,
                  end: nextEnd,
                  selfId: scheduleId,
                });
        } else if (changes.replace_regular === undefined && samePlace) {
          nextReplaces = current.replaces_class_ids ?? [];
        }
      } else if (nextDate && samePlace) {
        // Remembered, so reactivating the class restores the replacement.
        nextReplaces = current.replaces_class_ids ?? [];
      }
      const stillReplaced = nextStatus === "cancelled" ? [] : nextReplaces;
      const released = oldReplaces.filter(
        (id) => !(samePlace && stillReplaced.includes(id))
      );
      if (current.date && released.length > 0) {
        await assertReplacedClassesCanReturn(tx, db, {
          replacementId: scheduleId,
          classIds: released,
          date: current.date,
          stillThere:
            nextStatus !== "cancelled" && nextDate === current.date
              ? {
                  roomId: nextRoomId,
                  start: nextStart,
                  end: nextEnd,
                  title: changes.course_title ?? current.course_title,
                }
              : undefined,
        });
      }

      const slotChanged =
        current.status === "cancelled" ||
        !samePlace ||
        nextDay !== current.day_of_week ||
        rangeChanged ||
        nextStart !== currentStart ||
        nextEnd !== currentEnd ||
        released.length > 0;

      const slot = {
        roomId: nextRoomId,
        dayOfWeek: nextDay,
        activityDate: nextDate || undefined,
        startDate: nextStartDate || undefined,
        endDate: nextEndDate || undefined,
        skippedDates: nextDate ? [] : current.skipped_dates,
        replacesClassIds: nextReplaces,
        startMinutes: nextStart,
        endMinutes: nextEnd,
        excludeScheduleId: scheduleId,
      };
      const nextLecturer = changes.lecturer_name ?? current.lecturer_name;
      const teacherChanged =
        lecturerKey(nextLecturer) !== lecturerKey(current.lecturer_name);

      let room: Room | undefined;
      if (nextStatus !== "cancelled" && slotChanged) {
        room = await assertNoRoomOverlap(tx, db, slot);
      } else {
        const roomSnap = await tx.get(
          db.collection(COLLECTIONS.ROOMS).doc(nextRoomId)
        );
        room = roomSnap.data() as Room | undefined;
        if (!room && nextRoomId !== current.room_id) {
          throw new Error("Selected room does not exist.");
        }
      }

      if (nextStatus !== "cancelled" && (slotChanged || teacherChanged)) {
        await assertLecturerFree(tx, db, nextLecturer, slot);
      }

      const stored: Record<string, unknown> = { ...changes };
      delete stored.replace_regular;
      // Remove settings that no longer apply rather than storing empty values.
      const optional = {
        date: nextDate,
        start_date: nextStartDate,
        end_date: nextEndDate,
        replaces_class_ids: nextReplaces.length > 0 ? nextReplaces : "",
        skipped_dates:
          !nextDate && current.skipped_dates?.length ? current.skipped_dates : "",
      };
      for (const [key, value] of Object.entries(optional)) {
        if (value) stored[key] = value;
        else if (key in current || key in stored) stored[key] = FieldValue.delete();
      }

      const audit = buildAuditUpdateFields(actor.uid);
      tx.update(docRef, {
        ...stored,
        // Keep the copied room details in step with the room itself.
        ...(room ? { room_name: room.name, campus: room.campus } : {}),
        day_of_week: nextDay,
        start_minutes: nextStart,
        end_minutes: nextEnd,
        ...audit,
      });

      writeAuditLogInTransaction(tx, db, {
        collection: "class_schedules",
        document_id: scheduleId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { changes },
        // Kept so History can undo this edit.
        before: { ...current },
        after_updated_at: audit.updated_at,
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

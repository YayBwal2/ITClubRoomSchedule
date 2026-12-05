"use server";

import type { Firestore } from "firebase-admin/firestore";
import {
  COLLECTIONS,
  buildAuditUpdateFields,
  getTodayYangonDate,
  isDocumentId,
  parseTimeToMinutes,
} from "@/lib/firebase/collections";
import { formatClock } from "@/lib/day-timeline";
import { shortClassName } from "@/lib/class-names";
import {
  errorMessage,
  requireActor,
  requireTimetableEditor,
} from "@/lib/firebase/action-helpers";
import { writeAuditLogInTransaction } from "@/lib/firebase/overlap";
import { formatDate, formatTimeRange } from "@/lib/format";
import { updateClassSchedule } from "@/actions/schedules";
import { cancelClassSchedule, restoreClassDate, skipClassDate } from "@/actions/admin";
import { AuditLog, ClassSchedule } from "@/types/database";

/** How far back History looks. */
const HISTORY_SIZE = 150;

export interface HistoryEntry {
  id: string;
  when: string;
  who: string;
  /** What happened, in a word or two */
  what: string;
  classTitle: string;
  classInfo: string;
  /** Before → after, one line per field, for edits */
  changes: string[];
  canUndo: boolean;
  /** Why it cannot be undone, when it cannot */
  undoNote: string | null;
  undoneAt: string | null;
  undoneBy: string | null;
}

const FIELD_LABELS: Record<string, string> = {
  room_id: "Room",
  course_code: "Code",
  course_title: "Name",
  lecturer_name: "Lecturer",
  batch: "Batch",
  day_of_week: "Day",
  date: "Single date",
  start_date: "First day",
  end_date: "Last day",
  start_time: "Starts",
  end_time: "Ends",
  status: "Status",
};

/** The fields an edit can be put back to. */
const RESTORABLE = Object.keys(FIELD_LABELS);

type Log = AuditLog;

interface Plan {
  kind: "cancel" | "revert" | "restoreDate" | "skipDate" | "reactivate" | "recreate";
  date?: string;
}

/** What undoing this change would do, or why it cannot be undone. */
function undoPlan(
  log: Log,
  current: ClassSchedule | undefined,
  today: string,
  isAdmin: boolean
): { plan: Plan } | { note: string } {
  if (log.undone_at) return { note: "Already undone." };
  const details = (log.details ?? {}) as Record<string, unknown>;

  if (log.action === "delete") {
    if (current) return { note: "A class with this record already exists." };
    if (!details.room_id || !details.course_title) return { note: "No saved copy to bring back." };
    if (!isAdmin) return { note: "Only an Admin can bring back a deleted class." };
    return { plan: { kind: "recreate" } };
  }
  if (!current) return { note: "This class has since been deleted." };
  if (log.action === "create" && details.restored_from_history) {
    return {
      note:
        current.status === "cancelled"
          ? "Brought back as cancelled. Use Reactivate in the list to use it again."
          : "Brought back from History.",
    };
  }
  // Undoing a cancel only reactivates the class, so later edits made while it
  // was cancelled are kept; the room and lecturer checks still run.
  if (log.action === "cancel") {
    return current.status === "cancelled"
      ? { plan: { kind: "reactivate" } }
      : { note: "This class is active again already." };
  }
  if (!log.after_updated_at) return { note: "Made before History kept earlier versions." };
  if (current.updated_at !== log.after_updated_at) {
    return { note: "Changed again since. Undo the later change first." };
  }

  if (log.action === "create") return { plan: { kind: "cancel" } };
  if (log.action === "update") {
    if (typeof details.skipped_date === "string") {
      return { plan: { kind: "restoreDate", date: details.skipped_date } };
    }
    if (typeof details.restored_date === "string") {
      if (details.restored_date < today) return { note: "That date has passed." };
      return { plan: { kind: "skipDate", date: details.restored_date } };
    }
    if (log.before) return { plan: { kind: "revert" } };
    return { note: "Made before History kept earlier versions." };
  }
  return { note: "This change cannot be undone." };
}

async function loadLogs(db: Firestore): Promise<Log[]> {
  const snap = await db
    .collection(COLLECTIONS.AUDIT_LOGS)
    .where("collection", "==", "class_schedules")
    .orderBy("created_at", "desc")
    .limit(HISTORY_SIZE)
    .get();
  return snap.docs.map((doc) => ({ ...(doc.data() as Log), id: doc.id }));
}

/** Recent changes to the class timetable, newest first. Admins and class SSEs. */
export async function getClassHistory(): Promise<{
  data: HistoryEntry[] | null;
  error: string | null;
}> {
  try {
    const auth = await requireTimetableEditor(
      "Forbidden: Only Admin or the class SSE can see the timetable history."
    );
    if (!auth.ok) return { data: null, error: auth.error };
    const { db } = auth;
    const isAdmin = auth.actor.role === "admin";

    const [logs, classSnap, profileSnap, roomSnap] = await Promise.all([
      loadLogs(db),
      db.collection(COLLECTIONS.CLASS_SCHEDULES).get(),
      db.collection(COLLECTIONS.PROFILES).get(),
      db.collection(COLLECTIONS.ROOMS).get(),
    ]);
    const classes = new Map(
      classSnap.docs.map((doc) => [doc.id, { ...(doc.data() as ClassSchedule), id: doc.id }])
    );
    const names = new Map(profileSnap.docs.map((doc) => [doc.id, String(doc.data().full_name ?? "")]));
    const roomNames = new Map(roomSnap.docs.map((doc) => [doc.id, String(doc.data().name ?? "")]));
    const today = getTodayYangonDate();

    const show = (key: string, value: unknown) => {
      if (value === undefined || value === null || value === "") return "none";
      if (key === "room_id") return roomNames.get(String(value)) || "a removed room";
      if (key === "date" || key === "start_date" || key === "end_date") return formatDate(String(value));
      if (key === "start_time" || key === "end_time") {
        const minutes = parseTimeToMinutes(String(value));
        return minutes < 0 ? String(value) : formatClock(minutes);
      }
      return String(value);
    };

    const entries = logs.map((log): HistoryEntry => {
      const details = (log.details ?? {}) as Record<string, unknown>;
      const current = classes.get(log.document_id);
      const known = (current ?? (log.action === "delete" ? details : log.before) ?? {}) as Partial<ClassSchedule>;
      const changes: string[] = [];
      let what = "Changed";

      if (log.action === "create") what = details.restored_from_history ? "Brought back" : "Added";
      else if (log.action === "cancel") what = "Cancelled";
      else if (log.action === "delete") what = "Deleted";
      else if (typeof details.skipped_date === "string") {
        what = "Skipped a date";
        changes.push(`No class on ${formatDate(details.skipped_date)}`);
      } else if (typeof details.restored_date === "string") {
        what = "Brought a date back";
        changes.push(`Class on ${formatDate(details.restored_date)} again`);
      } else {
        const edits = (details.changes ?? {}) as Record<string, unknown>;
        const onlyStatus = Object.keys(edits).every((key) => key === "status");
        what = onlyStatus && edits.status === "active" ? "Reactivated" : onlyStatus ? "Cancelled" : "Edited";
        const before = (log.before ?? {}) as Record<string, unknown>;
        for (const key of RESTORABLE) {
          if (!(key in edits)) continue;
          const from = show(key, before[key]);
          const to = show(key, edits[key]);
          if (!log.before) changes.push(`${FIELD_LABELS[key]}: now ${to}`);
          else if (from !== to) changes.push(`${FIELD_LABELS[key]}: ${from} → ${to}`);
        }
      }

      const result = undoPlan(log, current, today, isAdmin);
      return {
        id: log.id,
        when: log.created_at,
        who: names.get(log.actor_id) || (log.actor_role === "system" ? "System" : "Someone"),
        what,
        classTitle: known.course_title ? shortClassName(known.course_title) : "A class",
        classInfo: [
          [known.course_code, known.batch].filter(Boolean).join(" · "),
          known.date ? formatDate(known.date) : known.day_of_week,
          known.start_time && known.end_time ? formatTimeRange(known.start_time, known.end_time) : "",
          known.room_id ? roomNames.get(known.room_id) || known.room_name || "" : known.room_name || "",
        ]
          .filter(Boolean)
          .join(" · "),
        changes,
        canUndo: "plan" in result,
        undoNote: "note" in result ? result.note : null,
        undoneAt: log.undone_at ?? null,
        undoneBy: log.undone_by ? names.get(log.undone_by) || "Someone" : null,
      };
    });
    return { data: entries, error: null };
  } catch (err) {
    return { data: null, error: errorMessage(err, "Failed to load the timetable history") };
  }
}

/**
 * Put a class back the way it was before one change. It goes through the same
 * actions as a normal change, so room and lecturer clashes are still refused,
 * and it is refused if the class has changed again since.
 */
export async function undoClassChange(
  logId: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireTimetableEditor(
      "Forbidden: Only Admin or the class SSE can undo timetable changes."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(logId)) return { success: false, error: "Invalid history entry." };
    const { actor, db } = auth;

    const logRef = db.collection(COLLECTIONS.AUDIT_LOGS).doc(logId);
    const logSnap = await logRef.get();
    const log = logSnap.exists ? ({ ...(logSnap.data() as Log), id: logSnap.id }) : null;
    if (!log || log.collection !== "class_schedules") {
      return { success: false, error: "History entry not found." };
    }
    const classRef = db.collection(COLLECTIONS.CLASS_SCHEDULES).doc(log.document_id);
    const classSnap = await classRef.get();
    const current = classSnap.exists ? (classSnap.data() as ClassSchedule) : undefined;
    const result = undoPlan(log, current, getTodayYangonDate(), actor.role === "admin");
    if (!("plan" in result)) return { success: false, error: result.note };
    const { plan } = result;

    let outcome: { success: boolean; error: string | null };
    if (plan.kind === "cancel") outcome = await cancelClassSchedule(log.document_id);
    else if (plan.kind === "reactivate") outcome = await updateClassSchedule(log.document_id, { status: "active" });
    else if (plan.kind === "restoreDate") outcome = await restoreClassDate(log.document_id, plan.date as string);
    else if (plan.kind === "skipDate") outcome = await skipClassDate(log.document_id, plan.date as string);
    else if (plan.kind === "revert") {
      const before = log.before ?? {};
      const fields = Object.fromEntries(
        RESTORABLE.map((key) => [key, before[key] ?? (["date", "start_date", "end_date"].includes(key) ? "" : undefined)])
          .filter(([, value]) => value !== undefined)
      );
      outcome = await updateClassSchedule(log.document_id, fields);
    } else {
      // A deleted class comes back as it was when deleted: cancelled, so it
      // takes no room until someone brings it back.
      const admin = await requireActor(["admin"], "Forbidden: Only Admins can bring back a deleted class.");
      if (!admin.ok) return { success: false, error: admin.error };
      await db.runTransaction(async (tx) => {
        if ((await tx.get(classRef)).exists) throw new Error("A class with this record already exists.");
        const audit = buildAuditUpdateFields(actor.uid);
        const copy: Record<string, unknown> = { ...(log.details as Record<string, unknown>), id: log.document_id, status: "cancelled", ...audit };
        tx.set(classRef, copy);
        writeAuditLogInTransaction(tx, db, {
          collection: "class_schedules",
          document_id: log.document_id,
          action: "create",
          actor_id: actor.uid,
          actor_role: actor.role,
          details: { restored_from_history: logId, course_title: copy.course_title },
          after_updated_at: audit.updated_at,
        });
      });
      outcome = { success: true, error: null };
    }
    if (!outcome.success) return outcome;

    await db.runTransaction(async (tx) => {
      if (!(await tx.get(logRef)).exists) return;
      tx.update(logRef, { undone_at: new Date().toISOString(), undone_by: actor.uid });
    });
    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to undo the change") };
  }
}

"use server";

import type { Firestore } from "firebase-admin/firestore";
import {
  COLLECTIONS,
  buildAuditCreateFields,
  buildAuditUpdateFields,
  getDayOfWeekFromDate,
  getTimeWindow,
  hasTimeOverlap,
  isCalendarDate,
  parseTimeToMinutes,
  isDocumentId,
} from "@/lib/firebase/collections";
import {
  errorMessage,
  mapProposalToBooking,
  requireActor,
  requireReviewer,
} from "@/lib/firebase/action-helpers";
import { after } from "next/server";
import { emailRequestForm } from "@/lib/request-email";
import {
  assertNoRoomOverlap,
  hasRequiredRole,
  writeAuditLogInTransaction,
} from "@/lib/firebase/overlap";
import { isRateLimited } from "@/lib/rate-limit";
import { classesOnDate } from "@/lib/class-dates";
import { getRooms } from "@/actions/rooms";
import {
  ActivityProposal,
  Booking,
  ClassSchedule,
  DayOfWeek,
  DaySchedule,
  Room,
  RoomAvailabilityResult,
  RoomBusySlot,
} from "@/types/database";

type ProposalWriteInput = Omit<
  ActivityProposal,
  | "id"
  | "coordinator_id"
  | "status"
  | "created_at"
  | "updated_at"
  | "created_by"
  | "updated_by"
  | "reviewed_by"
  | "reviewed_at"
  | "cancelled_at"
  | "cancelled_by"
> & { coordinator_id?: string };

const TOO_MANY_REQUESTS =
  "Too many requests. Please wait a minute and try again.";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getTodayYangonDate(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Yangon" }).format(
    new Date()
  );
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined)
  ) as T;
}

function sanitizeSuppliers(
  suppliers?: { name: string; phone: string }[]
): { ok: true; value: { name: string; phone: string }[] } | { ok: false; error: string } {
  if (!suppliers || suppliers.length === 0) return { ok: true, value: [] };

  const cleaned: { name: string; phone: string }[] = [];
  for (const item of suppliers) {
    const name = item.name?.trim() || "";
    const phone = item.phone?.trim() || "";
    if (!name && !phone) continue;
    if (!name || !phone) {
      return {
        ok: false,
        error: "Each supplier entry must include both a supplier name and phone number.",
      };
    }
    cleaned.push({ name, phone });
  }
  return { ok: true, value: cleaned };
}

function sanitizeEquipment(items?: string[]): string[] {
  if (!items || items.length === 0) return [];
  return Array.from(
    new Set(items.map((item) => item.trim()).filter((item) => item.length > 0))
  );
}

interface ValidatedProposalFields {
  title: string;
  club_name: string;
  description: string;
  expected_attendees: number;
  room_id: string;
  activity_date: string;
  start_time: string;
  end_time: string;
  start_minutes: number;
  end_minutes: number;
  coordinator_name: string;
  expected_budget?: string;
  budget_details?: string;
  suppliers?: { name: string; phone: string }[];
  organizer_name?: string;
  organizer_role?: string;
  organizer_email?: string;
  organizer_phone?: string;
  additional_requests?: string;
  requested_equipment?: string[];
}

function validateProposalInput(
  proposal: ProposalWriteInput,
  fallbackOrganizerName: string
):
  | { ok: true; data: ValidatedProposalFields }
  | { ok: false; error: string } {
  const title = proposal.title?.trim() || "";
  const clubName = proposal.club_name?.trim() || "";
  const description = proposal.description?.trim() || "";
  const roomId = proposal.room_id?.trim() || "";
  const activityDate = proposal.activity_date?.trim() || "";

  if (title.length < 3) {
    return { ok: false, error: "Event title must be at least 3 characters." };
  }
  if (clubName.length < 2) {
    return { ok: false, error: "Please enter your club or society name." };
  }
  if (description.length < 3) {
    return { ok: false, error: "Please provide a brief event description." };
  }
  if (!roomId) {
    return { ok: false, error: "Please select a campus and room." };
  }
  if (!isCalendarDate(activityDate)) {
    return { ok: false, error: "Please provide a valid activity date (YYYY-MM-DD)." };
  }
  if (activityDate < getTodayYangonDate()) {
    return {
      ok: false,
      error: "Activity date cannot be in the past. Please choose today or a future date.",
    };
  }

  const attendees = Number(proposal.expected_attendees);
  if (!Number.isInteger(attendees) || attendees < 1) {
    return { ok: false, error: "Expected attendees must be at least 1." };
  }

  // Always derived from the time strings: client-sent minute values could
  // disagree with the times shown and slip past the room clash check.
  const startMinutes = parseTimeToMinutes(proposal.start_time);
  const endMinutes = parseTimeToMinutes(proposal.end_time);

  if (startMinutes < 0 || endMinutes < 0 || endMinutes <= startMinutes) {
    return {
      ok: false,
      error: "Invalid time slot: end time must be after start time.",
    };
  }

  const organizerEmail = proposal.organizer_email?.trim();
  if (organizerEmail && !EMAIL_PATTERN.test(organizerEmail)) {
    return { ok: false, error: "Please enter a valid organizer email address." };
  }

  const supplierResult = sanitizeSuppliers(proposal.suppliers);
  if (!supplierResult.ok) {
    return { ok: false, error: supplierResult.error };
  }

  const equipment = sanitizeEquipment(proposal.requested_equipment);
  const expectedBudget = proposal.expected_budget?.trim() || undefined;
  const budgetDetails = proposal.budget_details?.trim() || undefined;
  const additionalRequests = proposal.additional_requests?.trim() || undefined;
  const organizerName = proposal.organizer_name?.trim() || undefined;
  const organizerRole = proposal.organizer_role?.trim() || undefined;
  const organizerPhone = proposal.organizer_phone?.trim() || undefined;

  return {
    ok: true,
    data: {
      title,
      club_name: clubName,
      description,
      expected_attendees: attendees,
      room_id: roomId,
      activity_date: activityDate,
      start_time: proposal.start_time.trim(),
      end_time: proposal.end_time.trim(),
      start_minutes: startMinutes,
      end_minutes: endMinutes,
      coordinator_name:
        proposal.coordinator_name?.trim() || organizerName || fallbackOrganizerName,
      expected_budget: expectedBudget,
      budget_details: budgetDetails,
      suppliers: supplierResult.value.length > 0 ? supplierResult.value : undefined,
      organizer_name: organizerName,
      organizer_role: organizerRole,
      organizer_email: organizerEmail || undefined,
      organizer_phone: organizerPhone,
      additional_requests: additionalRequests,
      requested_equipment: equipment.length > 0 ? equipment : undefined,
    },
  };
}

/** Work to finish after the reply is sent; run straight away outside a request (tests, scripts). */
function runAfterResponse(task: () => Promise<unknown>) {
  try {
    after(task);
  } catch {
    void task().catch(() => undefined);
  }
}

/**
 * Send a request's Event Request Form to the events team again, for example
 * after email was set up or a send failed. Admins and club SSEs.
 */
export async function resendRequestEmail(
  proposalId: string
): Promise<{ success: boolean; error: string | null; status?: string }> {
  try {
    const auth = await requireReviewer(
      "Forbidden: Only an Admin or the club SSE can send the form again."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(proposalId)) return { success: false, error: "Invalid request ID." };
    const outcome = await emailRequestForm(auth.db, proposalId);
    return outcome.status === "sent"
      ? { success: true, error: null, status: outcome.status }
      : { success: false, error: outcome.error, status: outcome.status };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to send the form") };
  }
}

const NO_CLUB =
  "Your account has no club yet. Ask an Admin to set it on the Users page.";

/**
 * The club a coordinator requests for: always their account's own club, never
 * typed (one account per club). "" for Admins, who may name any club; null
 * when a coordinator has no club yet.
 */
function ownClub(actor: { role: string; profile: { club_name?: string | null } }): string | null {
  if (actor.role !== "coordinator") return "";
  return actor.profile.club_name?.trim() || null;
}

function assertRoomCapacity(room: Room, expectedAttendees: number): void {
  if (expectedAttendees > room.capacity) {
    throw new Error(
      `Room "${room.name}" seats up to ${room.capacity} people, which cannot accommodate ${expectedAttendees} attendees. Please select a larger room.`
    );
  }
}

async function findAlternativeRooms(
  db: Firestore,
  params: {
    campus: string;
    excludeRoomId: string;
    activityDate: string;
    dayOfWeek: DayOfWeek;
    startMinutes: number;
    endMinutes: number;
    minCapacity: number;
  }
): Promise<Room[]> {
  const [roomsSnap, proposalsSnap, schedulesSnap] = await Promise.all([
    db.collection(COLLECTIONS.ROOMS).where("status", "==", "active").get(),
    db
      .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
      .where("activity_date", "==", params.activityDate)
      .get(),
    db
      .collection(COLLECTIONS.CLASS_SCHEDULES)
      .where("day_of_week", "==", params.dayOfWeek)
      .get(),
  ]);

  const busyRoomIds = new Set<string>();

  for (const doc of proposalsSnap.docs) {
    const p = doc.data() as ActivityProposal;
    if (p.status !== "approved" && p.status !== "pending") continue;
    const { start: pStart, end: pEnd } = getTimeWindow(p);
    if (hasTimeOverlap(params.startMinutes, params.endMinutes, pStart, pEnd)) {
      busyRoomIds.add(p.room_id);
    }
  }

  const classes = schedulesSnap.docs.map(
    (doc) => ({ ...(doc.data() as ClassSchedule), id: doc.id })
  );
  for (const s of classesOnDate(classes, params.activityDate)) {
    const { start: sStart, end: sEnd } = getTimeWindow(s);
    if (hasTimeOverlap(params.startMinutes, params.endMinutes, sStart, sEnd)) {
      busyRoomIds.add(s.room_id);
    }
  }

  return roomsSnap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }) as Room)
    .filter(
      (room) =>
        room.id !== params.excludeRoomId &&
        room.capacity >= params.minCapacity &&
        !busyRoomIds.has(room.id)
    )
    .sort(
      (a, b) =>
        Number(a.campus !== params.campus) - Number(b.campus !== params.campus) ||
        a.campus.localeCompare(b.campus) ||
        a.name.localeCompare(b.name)
    )
    .slice(0, 6);
}

/**
 * What other coordinators may know about an approved event: enough to show that
 * the room is taken. Contact, budget and supplier details are never included.
 */
function toPublicProposal(p: ActivityProposal): ActivityProposal {
  return {
    id: p.id,
    title: p.title,
    club_name: p.club_name,
    campus: p.campus,
    room_id: p.room_id,
    room_name: p.room_name,
    activity_date: p.activity_date,
    start_time: p.start_time,
    end_time: p.end_time,
    start_minutes: p.start_minutes,
    end_minutes: p.end_minutes,
    status: p.status,
    created_at: p.created_at,
    updated_at: p.updated_at,
    coordinator_id: "",
    coordinator_name: "",
    description: "",
    expected_attendees: 0,
  };
}

/** On the schedule, someone else's booking is only "Unavailable" or "Requested". */
function toBusyProposal(p: ActivityProposal): ActivityProposal {
  return {
    ...toPublicProposal(p),
    title: p.status === "pending" ? "Requested" : "Unavailable",
    club_name: "",
  };
}

/** A class as a coordinator sees it: when and where, nothing else. */
function toBusyClass(c: ClassSchedule): ClassSchedule {
  return {
    id: c.id,
    campus: c.campus,
    room_id: c.room_id,
    room_name: c.room_name,
    day_of_week: c.day_of_week,
    ...(c.date ? { date: c.date } : {}),
    start_time: c.start_time,
    end_time: c.end_time,
    start_minutes: c.start_minutes,
    end_minutes: c.end_minutes,
    status: c.status,
    course_code: "",
    course_title: "Unavailable",
    lecturer_name: "",
    batch: "",
  };
}

/**
 * Fetch proposals visible to the current user. Admin/SSE see all in full.
 * Coordinators see their own in full, plus others' approved events with only
 * the public fields.
 */
export async function getActivityProposals(): Promise<{
  data: ActivityProposal[] | null;
  error: string | null;
}> {
  try {
    const auth = await requireActor();
    if (!auth.ok) return { data: null, error: auth.error };

    const { actor, db } = auth;
    const collectionRef = db.collection(COLLECTIONS.ACTIVITY_PROPOSALS);

    if (hasRequiredRole(actor.role, ["admin", "sse"])) {
      const snap = await collectionRef.orderBy("created_at", "desc").get();
      return {
        data: snap.docs.map(
          (doc) => ({ id: doc.id, ...doc.data() }) as ActivityProposal
        ),
        error: null,
      };
    }

    const [ownSnap, approvedSnap] = await Promise.all([
      collectionRef
        .where("coordinator_id", "==", actor.uid)
        .orderBy("created_at", "desc")
        .get(),
      collectionRef
        .where("status", "==", "approved")
        .orderBy("created_at", "desc")
        .get(),
    ]);

    const merged = new Map<string, ActivityProposal>();
    for (const doc of approvedSnap.docs) {
      const proposal = { ...doc.data(), id: doc.id } as ActivityProposal;
      merged.set(doc.id, toPublicProposal(proposal));
    }
    // Own proposals go last so their full version replaces the public one.
    for (const doc of ownSnap.docs) {
      merged.set(doc.id, { ...doc.data(), id: doc.id } as ActivityProposal);
    }

    const sorted = Array.from(merged.values()).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
    return { data: sorted, error: null };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch activity proposals"),
    };
  }
}

/**
 * Classes and activities on one date, for the calendar and booking form. Reads
 * only that day's records. Admin/SSE see every pending and approved activity;
 * Coordinators see approved ones (public fields for others') and their own
 * pending requests.
 */
export async function getDaySchedule(
  date: string
): Promise<{ data: DaySchedule | null; error: string | null }> {
  try {
    const auth = await requireActor();
    if (!auth.ok) return { data: null, error: auth.error };

    const dayOfWeek = isCalendarDate(date) ? getDayOfWeekFromDate(date) : null;
    if (!dayOfWeek) {
      return { data: null, error: "Please provide a valid date (YYYY-MM-DD)." };
    }

    const { actor, db } = auth;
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
    const classes = new Map(
      [...weeklySnap.docs, ...datedSnap.docs].map((doc) => [
        doc.id,
        { ...(doc.data() as ClassSchedule), id: doc.id },
      ])
    );

    const isStaff = hasRequiredRole(actor.role, ["admin", "sse"]);
    const proposals: ActivityProposal[] = [];
    for (const doc of proposalSnap.docs) {
      const p = { ...doc.data(), id: doc.id } as ActivityProposal;
      const full = isStaff || p.coordinator_id === actor.uid;
      // A waiting request holds its slot, so everyone must see that it is taken.
      if (p.status === "approved" || p.status === "pending") {
        proposals.push(full ? p : toBusyProposal(p));
      }
    }

    const meeting = classesOnDate([...classes.values()], date);
    return {
      data: {
        classes: isStaff ? meeting : meeting.map(toBusyClass),
        proposals,
      },
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to load the day's schedule"),
    };
  }
}

/**
 * Everything the calendar shows for one date. The browser sends Server Actions
 * one at a time, so one request that reads in parallel is much quicker than two.
 * Each of the reads below checks the caller itself.
 */
export async function getScheduleBoard(date: string): Promise<{
  data: { rooms: Room[]; day: DaySchedule } | null;
  error: string | null;
}> {
  const [rooms, day] = await Promise.all([getRooms(), getDaySchedule(date)]);
  if (!rooms.data || !day.data) {
    return { data: null, error: rooms.error || day.error };
  }
  return { data: { rooms: rooms.data, day: day.data }, error: null };
}

/**
 * A marker that changes whenever bookings, classes or rooms change: the id of
 * the newest history entry, since every saved change writes one in the same
 * step. The Room schedule checks this once a minute (one read) and reloads the
 * whole day (about 40 reads) only when it differs.
 */
export async function getScheduleVersion(): Promise<{ data: string | null; error: string | null }> {
  try {
    const auth = await requireActor();
    if (!auth.ok) return { data: null, error: auth.error };
    const snap = await auth.db
      .collection(COLLECTIONS.AUDIT_LOGS)
      .orderBy("created_at", "desc")
      .limit(1)
      .get();
    return { data: snap.docs[0]?.id ?? "", error: null };
  } catch (err) {
    return { data: null, error: errorMessage(err, "Failed to check for changes") };
  }
}

/**
 * Fetch only proposals submitted by the currently signed-in coordinator (or admin).
 */
export async function getMyActivityProposals(): Promise<{
  data: ActivityProposal[] | null;
  error: string | null;
}> {
  try {
    const auth = await requireActor(
      ["coordinator", "admin"],
      "Forbidden: SSE accounts have view-only access and do not manage proposals."
    );
    if (!auth.ok) return { data: null, error: auth.error };

    const snap = await auth.db
      .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
      .where("coordinator_id", "==", auth.actor.uid)
      .orderBy("created_at", "desc")
      .get();

    return {
      data: snap.docs.map(
        (doc) => ({ id: doc.id, ...doc.data() }) as ActivityProposal
      ),
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch your proposals"),
    };
  }
}

/**
 * Create a new pending activity proposal after server-side validation and atomic overlap check.
 */
export async function createActivityProposal(
  proposal: ProposalWriteInput
): Promise<{ success: boolean; error: string | null; data?: ActivityProposal }> {
  try {
    const auth = await requireActor(
      ["coordinator", "admin"],
      "Forbidden: SSE accounts have view-only access and cannot submit proposals."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (await isRateLimited(auth.db, `proposal:${auth.actor.uid}`, 20, 60_000)) {
      return { success: false, error: TOO_MANY_REQUESTS };
    }

    const { actor, db } = auth;
    const club = ownClub(actor);
    if (club === null) return { success: false, error: NO_CLUB };
    const validated = validateProposalInput(
      club ? { ...proposal, club_name: club } : proposal,
      actor.profile.full_name
    );
    if (!validated.ok) return { success: false, error: validated.error };

    const fields = validated.data;
    const docRef = db.collection(COLLECTIONS.ACTIVITY_PROPOSALS).doc();
    const coordinatorId =
      actor.role === "admin" && proposal.coordinator_id
        ? proposal.coordinator_id
        : actor.uid;

    const createdProposal = await db.runTransaction(async (tx) => {
      const room = await assertNoRoomOverlap(tx, db, {
        roomId: fields.room_id,
        activityDate: fields.activity_date,
        startMinutes: fields.start_minutes,
        endMinutes: fields.end_minutes,
        holdPending: true,
        discreet: actor.role === "coordinator",
      });
      assertRoomCapacity(room, fields.expected_attendees);

      const record = stripUndefined({
        ...fields,
        id: docRef.id,
        coordinator_id: coordinatorId,
        campus: room.campus,
        room_name: room.name,
        status: "pending",
        reviewed_by: null,
        reviewed_at: null,
        rejection_reason: null,
        cancelled_at: null,
        cancelled_by: null,
        ...buildAuditCreateFields(actor.uid),
      }) as ActivityProposal;

      tx.set(docRef, record);
      writeAuditLogInTransaction(tx, db, {
        collection: "activity_proposals",
        document_id: docRef.id,
        action: "create",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: {
          room_id: record.room_id,
          activity_date: record.activity_date,
          start_time: record.start_time,
          end_time: record.end_time,
          equipment_count: record.requested_equipment?.length ?? 0,
          supplier_count: record.suppliers?.length ?? 0,
        },
      });

      return record;
    });

    // Email the filled form to the events team once the reply has gone out,
    // so the coordinator does not wait for Microsoft.
    runAfterResponse(() => emailRequestForm(db, createdProposal.id));

    return { success: true, error: null, data: createdProposal };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to submit proposal") };
  }
}

/**
 * Edit an existing pending proposal owned by the coordinator (or any pending proposal as admin).
 */
export async function updateActivityProposal(
  proposalId: string,
  updates: ProposalWriteInput
): Promise<{ success: boolean; error: string | null; data?: ActivityProposal }> {
  try {
    const auth = await requireActor(
      ["coordinator", "admin"],
      "Forbidden: SSE accounts have view-only access and cannot edit proposals."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (await isRateLimited(auth.db, `proposal:${auth.actor.uid}`, 20, 60_000)) {
      return { success: false, error: TOO_MANY_REQUESTS };
    }

    if (!proposalId.trim()) {
      return { success: false, error: "Invalid proposal ID." };
    }

    const { actor, db } = auth;
    const club = ownClub(actor);
    if (club === null) return { success: false, error: NO_CLUB };
    const validated = validateProposalInput(
      club ? { ...updates, club_name: club } : updates,
      actor.profile.full_name
    );
    if (!validated.ok) return { success: false, error: validated.error };

    const fields = validated.data;
    const proposalRef = db.collection(COLLECTIONS.ACTIVITY_PROPOSALS).doc(proposalId);

    const updatedProposal = await db.runTransaction(async (tx) => {
      const snap = await tx.get(proposalRef);
      if (!snap.exists) {
        throw new Error("Proposal not found.");
      }

      const existing = { id: snap.id, ...snap.data() } as ActivityProposal;
      if (actor.role !== "admin" && existing.coordinator_id !== actor.uid) {
        throw new Error("Forbidden: You can only edit your own proposals.");
      }
      if (existing.status !== "pending") {
        throw new Error(
          `Cannot edit this proposal because its status is already "${existing.status}". Only pending proposals can be edited.`
        );
      }

      const room = await assertNoRoomOverlap(tx, db, {
        roomId: fields.room_id,
        activityDate: fields.activity_date,
        startMinutes: fields.start_minutes,
        endMinutes: fields.end_minutes,
        excludeProposalId: proposalId,
        // Only a move needs a free slot: editing the details must still work.
        holdPending:
          existing.room_id !== fields.room_id ||
          existing.activity_date !== fields.activity_date ||
          parseTimeToMinutes(existing.start_time) !== fields.start_minutes ||
          parseTimeToMinutes(existing.end_time) !== fields.end_minutes,
        discreet: actor.role === "coordinator",
      });
      assertRoomCapacity(room, fields.expected_attendees);

      const auditUpdates = buildAuditUpdateFields(actor.uid);
      const nextRecord: ActivityProposal = stripUndefined({
        ...existing,
        ...fields,
        campus: room.campus,
        room_name: room.name,
        ...auditUpdates,
      });

      const updatePayload = stripUndefined({
        ...fields,
        campus: room.campus,
        room_name: room.name,
        expected_budget: fields.expected_budget ?? null,
        budget_details: fields.budget_details ?? null,
        suppliers: fields.suppliers ?? [],
        additional_requests: fields.additional_requests ?? null,
        requested_equipment: fields.requested_equipment ?? [],
        ...auditUpdates,
      });

      tx.update(proposalRef, updatePayload);
      writeAuditLogInTransaction(tx, db, {
        collection: "activity_proposals",
        document_id: proposalId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: {
          room_id: nextRecord.room_id,
          activity_date: nextRecord.activity_date,
          start_time: nextRecord.start_time,
          end_time: nextRecord.end_time,
        },
      });

      return nextRecord;
    });

    return { success: true, error: null, data: updatedProposal };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to update proposal") };
  }
}

/**
 * Cancel a coordinator's own pending or upcoming approved proposal, freeing the room slot.
 */
export async function cancelActivityProposal(
  proposalId: string,
  reason?: string
): Promise<{ success: boolean; error: string | null; data?: ActivityProposal }> {
  try {
    const auth = await requireActor(
      ["coordinator", "admin"],
      "Forbidden: SSE accounts have view-only access and cannot cancel proposals."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (await isRateLimited(auth.db, `proposal:${auth.actor.uid}`, 20, 60_000)) {
      return { success: false, error: TOO_MANY_REQUESTS };
    }

    if (!proposalId.trim()) {
      return { success: false, error: "Invalid proposal ID." };
    }

    const { actor, db } = auth;
    const proposalRef = db.collection(COLLECTIONS.ACTIVITY_PROPOSALS).doc(proposalId);

    const cancelledProposal = await db.runTransaction(async (tx) => {
      const snap = await tx.get(proposalRef);
      if (!snap.exists) {
        throw new Error("Proposal not found.");
      }

      const existing = { id: snap.id, ...snap.data() } as ActivityProposal;
      if (actor.role !== "admin" && existing.coordinator_id !== actor.uid) {
        throw new Error("Forbidden: You can only cancel your own proposals.");
      }
      if (existing.status === "cancelled") {
        throw new Error("This proposal has already been cancelled.");
      }
      if (existing.status === "rejected") {
        throw new Error("Rejected proposals cannot be cancelled.");
      }
      if (
        existing.status === "approved" &&
        existing.activity_date < getTodayYangonDate()
      ) {
        throw new Error("Cannot cancel an approved event whose date has already passed.");
      }

      const now = new Date().toISOString();
      const cancelNote = reason?.trim() || null;
      const auditUpdates = buildAuditUpdateFields(actor.uid);

      tx.update(proposalRef, {
        status: "cancelled",
        cancelled_at: now,
        cancelled_by: actor.uid,
        rejection_reason: cancelNote ?? existing.rejection_reason ?? null,
        ...auditUpdates,
      });

      writeAuditLogInTransaction(tx, db, {
        collection: "activity_proposals",
        document_id: proposalId,
        action: "cancel",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: {
          previous_status: existing.status,
          reason: cancelNote,
        },
      });

      return {
        ...existing,
        status: "cancelled" as const,
        cancelled_at: now,
        cancelled_by: actor.uid,
        rejection_reason: cancelNote ?? existing.rejection_reason ?? null,
        ...auditUpdates,
      };
    });

    return { success: true, error: null, data: cancelledProposal };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to cancel proposal") };
  }
}

/**
 * Inspect room availability, busy/pending time slots, and alternative rooms for a date & window.
 */
export async function checkRoomAvailability(input: {
  room_id: string;
  activity_date: string;
  start_time: string;
  end_time: string;
  exclude_proposal_id?: string;
  expected_attendees?: number;
}): Promise<{ data: RoomAvailabilityResult | null; error: string | null }> {
  try {
    const auth = await requireActor();
    if (!auth.ok) return { data: null, error: auth.error };

    const dayOfWeek = getDayOfWeekFromDate(input.activity_date);
    if (!dayOfWeek) {
      return { data: null, error: "Invalid activity date format." };
    }

    const startMinutes = parseTimeToMinutes(input.start_time);
    const endMinutes = parseTimeToMinutes(input.end_time);
    if (startMinutes < 0 || endMinutes > 1440 || endMinutes <= startMinutes) {
      return { data: null, error: "End time must be later than start time." };
    }

    const { db } = auth;
    const roomSnap = await db.collection(COLLECTIONS.ROOMS).doc(input.room_id).get();
    if (!roomSnap.exists) {
      return { data: null, error: "Selected room does not exist." };
    }

    const room = { id: roomSnap.id, ...roomSnap.data() } as Room;

    const [approvedSnap, pendingSnap, dayScheduleSnap, dateScheduleSnap] =
      await Promise.all([
        db
          .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
          .where("room_id", "==", room.id)
          .where("activity_date", "==", input.activity_date)
          .where("status", "==", "approved")
          .orderBy("start_minutes", "asc")
          .get(),
        db
          .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
          .where("room_id", "==", room.id)
          .where("activity_date", "==", input.activity_date)
          .where("status", "==", "pending")
          .orderBy("start_minutes", "asc")
          .get(),
        db
          .collection(COLLECTIONS.CLASS_SCHEDULES)
          .where("room_id", "==", room.id)
          .where("day_of_week", "==", dayOfWeek)
          .get(),
        db
          .collection(COLLECTIONS.CLASS_SCHEDULES)
          .where("room_id", "==", room.id)
          .where("date", "==", input.activity_date)
          .get(),
      ]);

    const busySlots: RoomBusySlot[] = [];
    // A one-off class can match both queries, so de-duplicate by id.
    const roomClasses = new Map(
      [...dayScheduleSnap.docs, ...dateScheduleSnap.docs].map((doc) => [
        doc.id,
        { ...(doc.data() as ClassSchedule), id: doc.id },
      ])
    );

    for (const s of classesOnDate([...roomClasses.values()], input.activity_date)) {
      const { start: sStart, end: sEnd } = getTimeWindow(s);
      if (sStart < 0 || sEnd <= sStart) continue;

      busySlots.push({
        id: s.id,
        source: "class_schedule",
        title: s.course_title,
        subtitle: `${s.batch} • ${s.lecturer_name}`,
        start_time: s.start_time,
        end_time: s.end_time,
        start_minutes: sStart,
        end_minutes: sEnd,
      });
    }

    for (const doc of approvedSnap.docs) {
      if (doc.id === input.exclude_proposal_id) continue;
      const p = doc.data() as ActivityProposal;
      const { start: pStart, end: pEnd } = getTimeWindow(p);
      if (pStart < 0 || pEnd <= pStart) continue;

      busySlots.push({
        id: doc.id,
        source: "approved_proposal",
        title: p.title,
        subtitle: p.club_name,
        start_time: p.start_time,
        end_time: p.end_time,
        start_minutes: pStart,
        end_minutes: pEnd,
      });
    }

    busySlots.sort((a, b) => a.start_minutes - b.start_minutes);

    const pendingSlots: RoomBusySlot[] = pendingSnap.docs
      .filter((doc) => doc.id !== input.exclude_proposal_id)
      .map((doc) => {
        const p = doc.data() as ActivityProposal;
        const { start, end } = getTimeWindow(p);
        return {
          id: doc.id,
          source: "pending_proposal" as const,
          title: p.title,
          subtitle: p.club_name,
          start_time: p.start_time,
          end_time: p.end_time,
          start_minutes: start,
          end_minutes: end,
        };
      })
      .filter((slot) => slot.start_minutes >= 0 && slot.end_minutes > slot.start_minutes);

    // Saving a request again in its own slot is allowed.
    const own = pendingSnap.docs.find((doc) => doc.id === input.exclude_proposal_id);
    const ownTimes = own && getTimeWindow(own.data() as ActivityProposal);
    const keepsSlot =
      ownTimes?.start === startMinutes && ownTimes?.end === endMinutes;
    const isStaff = hasRequiredRole(auth.actor.role, ["admin", "sse"]);

    let conflictReason: string | null = null;
    if (room.status !== "active") {
      conflictReason = `Room "${room.name}" is currently under maintenance.`;
    } else if (
      input.expected_attendees &&
      input.expected_attendees > room.capacity
    ) {
      conflictReason = `Room "${room.name}" seats up to ${room.capacity} people, which is smaller than ${input.expected_attendees} expected attendees.`;
    } else {
      const hit = busySlots.find((slot) =>
        hasTimeOverlap(startMinutes, endMinutes, slot.start_minutes, slot.end_minutes)
      );
      const requested = pendingSlots.some((slot) =>
        hasTimeOverlap(startMinutes, endMinutes, slot.start_minutes, slot.end_minutes)
      );
      if (hit && !isStaff) {
        conflictReason = `Room "${room.name}" is unavailable from ${hit.start_time} - ${hit.end_time}.`;
      } else if (hit) {
        conflictReason =
          hit.source === "class_schedule"
            ? `Room "${room.name}" has a scheduled class "${hit.title}" (${hit.subtitle}) from ${hit.start_time} - ${hit.end_time}.`
            : `Room "${room.name}" is already booked for "${hit.title}" (${hit.subtitle}) from ${hit.start_time} - ${hit.end_time}.`;
      } else if (requested && !keepsSlot) {
        conflictReason = `Room "${room.name}" has already been requested for that time and is waiting for an answer.`;
      }
    }

    const isAvailable = conflictReason === null;
    const alternativeRooms = isAvailable
      ? []
      : await findAlternativeRooms(db, {
          campus: room.campus,
          excludeRoomId: room.id,
          activityDate: input.activity_date,
          dayOfWeek,
          startMinutes,
          endMinutes,
          minCapacity: Math.max(1, input.expected_attendees ?? 1),
        });

    return {
      data: {
        room,
        activity_date: input.activity_date,
        is_available: isAvailable,
        conflict_reason: conflictReason,
        busy_slots: isStaff
          ? busySlots
          : busySlots.map((slot) => ({ ...slot, title: "Unavailable", subtitle: "" })),
        pending_slots: isStaff
          ? pendingSlots
          : pendingSlots.map((slot) => ({ ...slot, title: "Requested", subtitle: "" })),
        alternative_rooms: alternativeRooms,
      },
      error: null,
    };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to check room availability"),
    };
  }
}

export async function getBookings(): Promise<{
  data: Booking[] | null;
  error: string | null;
}> {
  const res = await getActivityProposals();
  if (res.error || !res.data) {
    return { data: null, error: res.error };
  }
  return { data: res.data.map(mapProposalToBooking), error: null };
}

export async function createBooking(payload: {
  room_id: string;
  title: string;
  description?: string;
  start_time: string;
  end_time: string;
}): Promise<{ success: boolean; error: string | null; data?: Booking }> {
  const auth = await requireActor(["coordinator", "admin"]);
  if (!auth.ok) return { success: false, error: auth.error };

  const startDate = new Date(payload.start_time);
  const endDate = new Date(payload.end_time);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return { success: false, error: "Invalid ISO timestamp format." };
  }

  const res = await createActivityProposal({
    coordinator_name: auth.actor.profile.full_name,
    club_name: auth.actor.profile.club_name || "Student Club",
    title: payload.title,
    description: payload.description || "Room reservation",
    expected_attendees: 1,
    campus: "",
    room_id: payload.room_id,
    room_name: "",
    activity_date: startDate.toISOString().slice(0, 10),
    start_time: payload.start_time.slice(11, 16),
    end_time: payload.end_time.slice(11, 16),
  });

  if (!res.success || !res.data) {
    return { success: false, error: res.error };
  }

  return { success: true, error: null, data: mapProposalToBooking(res.data) };
}

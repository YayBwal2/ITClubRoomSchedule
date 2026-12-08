"use server";

import type { Firestore, Transaction } from "firebase-admin/firestore";
import {
  COLLECTIONS,
  buildAuditCreateFields,
  buildAuditUpdateFields,
  getTodayYangonDate,
  isDocumentId,
} from "@/lib/firebase/collections";
import { errorMessage, requireActor } from "@/lib/firebase/action-helpers";
import { writeAuditLogInTransaction } from "@/lib/firebase/overlap";
import { MAX_FACILITIES, MAX_FACILITY_LENGTH, cleanFacilities } from "@/lib/facilities";
import {
  ActivityProposal,
  AuditFields,
  ClassSchedule,
  Room,
  RoomStatus,
} from "@/types/database";

/*
 * Authorization model for every action in this file:
 * - getRooms: any signed-in, active user.
 * - getRoomDirectory: Admin and SSE (SSE is view-only).
 * - Anything that writes: Admin only.
 */

type RoomFields = Omit<Room, "id" | keyof AuditFields>;

const ROOM_STATUSES: readonly RoomStatus[] = ["active", "maintenance"];
const MAX_TEXT_LENGTH = 80;
const MAX_NOTES_LENGTH = 500;
const TEXT_FIELDS = ["name", "campus", "building"] as const;
const FLAG_FIELDS = ["has_projector", "has_ac", "has_whiteboard"] as const;
const REQUIRED_FIELDS = [
  ...TEXT_FIELDS,
  ...FLAG_FIELDS,
  "floor",
  "capacity",
  "status",
] as const;

function isIntegerBetween(value: unknown, min: number, max: number): boolean {
  return Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
}

/**
 * Copy only known room fields out of client input, validating each one.
 * Unknown keys (including `id` and audit fields) are dropped.
 */
function parseRoomFields(
  input: unknown,
  { requireAll }: { requireAll: boolean }
): { ok: true; value: Partial<RoomFields> } | { ok: false; error: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "Room details are required." };
  }

  const raw = input as Record<string, unknown>;
  const value: Record<string, unknown> = {};

  if (requireAll) {
    const missing = REQUIRED_FIELDS.find((field) => raw[field] === undefined);
    if (missing) {
      return { ok: false, error: `Room field "${missing}" is required.` };
    }
  }

  for (const field of TEXT_FIELDS) {
    if (raw[field] === undefined) continue;
    const text = typeof raw[field] === "string" ? raw[field].trim() : "";
    if (!text || text.length > MAX_TEXT_LENGTH) {
      return {
        ok: false,
        error: `Room ${field} must be 1 to ${MAX_TEXT_LENGTH} characters.`,
      };
    }
    value[field] = text;
  }

  for (const field of FLAG_FIELDS) {
    if (raw[field] === undefined) continue;
    if (typeof raw[field] !== "boolean") {
      return { ok: false, error: `Room field "${field}" must be true or false.` };
    }
    value[field] = raw[field];
  }

  if (raw.other_facilities !== undefined) {
    const names = raw.other_facilities;
    if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
      return { ok: false, error: "Facilities must be a list of names." };
    }
    const cleaned = cleanFacilities(names);
    if (cleaned.length > MAX_FACILITIES) {
      return { ok: false, error: `A room can list up to ${MAX_FACILITIES} extra facilities.` };
    }
    if (cleaned.some((name) => name.length > MAX_FACILITY_LENGTH)) {
      return {
        ok: false,
        error: `A facility name must be ${MAX_FACILITY_LENGTH} characters or fewer.`,
      };
    }
    value.other_facilities = cleaned;
  }

  if (raw.floor !== undefined) {
    if (!isIntegerBetween(raw.floor, -5, 100)) {
      return { ok: false, error: "Floor must be a whole number from -5 to 100." };
    }
    value.floor = raw.floor;
  }

  if (raw.capacity !== undefined) {
    if (!isIntegerBetween(raw.capacity, 1, 10000)) {
      return {
        ok: false,
        error: "Capacity must be a whole number from 1 to 10000.",
      };
    }
    value.capacity = raw.capacity;
  }

  if (raw.status !== undefined) {
    if (!ROOM_STATUSES.includes(raw.status as RoomStatus)) {
      return { ok: false, error: 'Room status must be "active" or "maintenance".' };
    }
    value.status = raw.status;
  }

  if (raw.notes !== undefined) {
    if (raw.notes !== null && typeof raw.notes !== "string") {
      return { ok: false, error: "Room notes must be text." };
    }
    const notes = raw.notes?.trim() || null;
    if (notes && notes.length > MAX_NOTES_LENGTH) {
      return {
        ok: false,
        error: `Room notes must be ${MAX_NOTES_LENGTH} characters or fewer.`,
      };
    }
    value.notes = notes;
  }

  return { ok: true, value: value as Partial<RoomFields> };
}

/** Room names must be unique within a campus (ignoring letter case). */
async function assertUniqueRoomName(
  tx: Transaction,
  db: Firestore,
  params: { roomId: string; campus: string; name: string }
): Promise<void> {
  const snap = await tx.get(
    db.collection(COLLECTIONS.ROOMS).where("campus", "==", params.campus)
  );
  const taken = snap.docs.some(
    (doc) =>
      doc.id !== params.roomId &&
      (doc.data() as Room).name.toLowerCase() === params.name.toLowerCase()
  );
  if (taken) {
    throw new Error(
      `A room named "${params.name}" already exists in ${params.campus}.`
    );
  }
}

/** Pending or approved activities in this room dated today or later. */
function isUpcomingBooking(proposal: ActivityProposal, today: string): boolean {
  return (
    (proposal.status === "pending" || proposal.status === "approved") &&
    proposal.activity_date >= today
  );
}

export async function getRooms(
  campus?: string
): Promise<{ data: Room[] | null; error: string | null }> {
  try {
    const auth = await requireActor();
    if (!auth.ok) return { data: null, error: auth.error };

    let query = auth.db
      .collection(COLLECTIONS.ROOMS)
      .where("status", "==", "active");

    if (campus) {
      query = query.where("campus", "==", campus);
    }

    const snap = await query.orderBy("name", "asc").get();
    return {
      data: snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Room),
      error: null,
    };
  } catch (err) {
    return { data: null, error: errorMessage(err, "Failed to fetch rooms") };
  }
}

/**
 * Every room, including those under maintenance, for the management view.
 */
export async function getRoomDirectory(filters?: {
  campus?: string;
  status?: RoomStatus;
}): Promise<{ data: Room[] | null; error: string | null }> {
  try {
    const auth = await requireActor(
      ["admin", "sse"],
      "Forbidden: Only Admin or SSE can view the room directory."
    );
    if (!auth.ok) return { data: null, error: auth.error };

    const snap = await auth.db
      .collection(COLLECTIONS.ROOMS)
      .orderBy("name", "asc")
      .get();
    const rooms = snap.docs
      .map((doc) => ({ ...doc.data(), id: doc.id }) as Room)
      .filter((room) => !filters?.campus || room.campus === filters.campus)
      .filter((room) => !filters?.status || room.status === filters.status);

    return { data: rooms, error: null };
  } catch (err) {
    return {
      data: null,
      error: errorMessage(err, "Failed to fetch the room directory"),
    };
  }
}

export async function createRoom(
  payload: Omit<Room, "id" | "created_at" | "updated_at" | "created_by" | "updated_by"> & {
    id?: string;
  }
): Promise<{ success: boolean; error: string | null; data?: Room }> {
  try {
    const auth = await requireActor(
      ["admin"],
      "Forbidden: Only Admins can create rooms."
    );
    if (!auth.ok) return { success: false, error: auth.error };

    const parsed = parseRoomFields(payload, { requireAll: true });
    if (!parsed.ok) return { success: false, error: parsed.error };
    if (payload.id && !isDocumentId(payload.id)) {
      return {
        success: false,
        error: "Room ID may only use letters, numbers, hyphens and underscores.",
      };
    }

    const { actor, db } = auth;
    const docRef = payload.id
      ? db.collection(COLLECTIONS.ROOMS).doc(payload.id)
      : db.collection(COLLECTIONS.ROOMS).doc();

    const roomData: Room = {
      ...(parsed.value as RoomFields),
      id: docRef.id,
      ...buildAuditCreateFields(actor.uid),
    };

    await db.runTransaction(async (tx) => {
      if ((await tx.get(docRef)).exists) {
        throw new Error(`Room "${docRef.id}" already exists.`);
      }
      await assertUniqueRoomName(tx, db, {
        roomId: docRef.id,
        campus: roomData.campus,
        name: roomData.name,
      });

      tx.set(docRef, roomData);
      writeAuditLogInTransaction(tx, db, {
        collection: "rooms",
        document_id: docRef.id,
        action: "create",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { campus: roomData.campus, name: roomData.name },
      });
    });

    return { success: true, error: null, data: roomData };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to create room") };
  }
}

/**
 * Update a room. A new name or campus is copied onto its classes and bookings.
 *
 * `affectedBookings` lists upcoming activities that no longer fit because the
 * room went into maintenance or became too small. They are not cancelled
 * automatically; an Admin decides what to do with them.
 */
export async function updateRoom(
  roomId: string,
  payload: Partial<Omit<Room, "id" | "created_at" | "created_by">>
): Promise<{
  success: boolean;
  error: string | null;
  affectedBookings?: ActivityProposal[];
}> {
  try {
    const auth = await requireActor(
      ["admin"],
      "Forbidden: Only Admins can update rooms."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(roomId)) {
      return { success: false, error: "Invalid room ID." };
    }

    const parsed = parseRoomFields(payload, { requireAll: false });
    if (!parsed.ok) return { success: false, error: parsed.error };
    const changes = parsed.value;
    if (Object.keys(changes).length === 0) {
      return { success: false, error: "No room changes were provided." };
    }

    const { actor, db } = auth;
    const roomRef = db.collection(COLLECTIONS.ROOMS).doc(roomId);

    const affectedBookings = await db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) {
        throw new Error("Room not found.");
      }

      const current = snap.data() as Room;
      const next = { ...current, ...changes };
      const moved =
        next.name !== current.name || next.campus !== current.campus;
      const closing =
        next.status === "maintenance" && current.status !== "maintenance";
      const shrinking = next.capacity < current.capacity;

      // All reads must happen before the first write in a transaction.
      if (moved) {
        await assertUniqueRoomName(tx, db, {
          roomId,
          campus: next.campus,
          name: next.name,
        });
      }
      const proposals =
        moved || closing || shrinking
          ? (
              await tx.get(
                db
                  .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
                  .where("room_id", "==", roomId)
              )
            ).docs
          : [];
      const schedules = moved
        ? (
            await tx.get(
              db
                .collection(COLLECTIONS.CLASS_SCHEDULES)
                .where("room_id", "==", roomId)
            )
          ).docs
        : [];

      const audit = buildAuditUpdateFields(actor.uid);
      tx.update(roomRef, { ...changes, ...audit });

      if (moved) {
        for (const doc of [...proposals, ...schedules]) {
          tx.update(doc.ref, {
            room_name: next.name,
            campus: next.campus,
            ...audit,
          });
        }
      }

      writeAuditLogInTransaction(tx, db, {
        collection: "rooms",
        document_id: roomId,
        action: "update",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { changes },
      });

      const today = getTodayYangonDate();
      return proposals
        .map(
          (doc) =>
            ({
              ...doc.data(),
              id: doc.id,
              room_name: next.name,
              campus: next.campus,
            }) as ActivityProposal
        )
        .filter(
          (p) =>
            isUpcomingBooking(p, today) &&
            (closing || (shrinking && p.expected_attendees > next.capacity))
        );
    });

    return { success: true, error: null, affectedBookings };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to update room") };
  }
}

/**
 * Permanently remove a room that has no active classes and no upcoming bookings.
 * Use maintenance status to close a room temporarily instead.
 */
export async function deleteRoom(
  roomId: string
): Promise<{ success: boolean; error: string | null }> {
  try {
    const auth = await requireActor(
      ["admin"],
      "Forbidden: Only Admins can delete rooms."
    );
    if (!auth.ok) return { success: false, error: auth.error };
    if (!isDocumentId(roomId)) {
      return { success: false, error: "Invalid room ID." };
    }

    const { actor, db } = auth;
    const roomRef = db.collection(COLLECTIONS.ROOMS).doc(roomId);

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists) throw new Error("Room not found.");
      const room = snap.data() as Room;

      const [scheduleSnap, proposalSnap] = await Promise.all([
        tx.get(
          db
            .collection(COLLECTIONS.CLASS_SCHEDULES)
            .where("room_id", "==", roomId)
        ),
        tx.get(
          db
            .collection(COLLECTIONS.ACTIVITY_PROPOSALS)
            .where("room_id", "==", roomId)
        ),
      ]);

      const today = getTodayYangonDate();
      const classCount = scheduleSnap.docs.filter((doc) => {
        const s = doc.data() as ClassSchedule;
        const lastDate = s.date || s.end_date;
        return s.status !== "cancelled" && (!lastDate || lastDate >= today);
      }).length;
      const bookingCount = proposalSnap.docs.filter((doc) =>
        isUpcomingBooking(doc.data() as ActivityProposal, today)
      ).length;

      if (classCount > 0 || bookingCount > 0) {
        throw new Error(
          `Cannot delete "${room.name}": it still has ${classCount} active class(es) and ${bookingCount} upcoming booking(s). Move or cancel them first, or set the room to maintenance.`
        );
      }

      tx.delete(roomRef);
      // The audit entry keeps a copy, since the record itself is gone.
      writeAuditLogInTransaction(tx, db, {
        collection: "rooms",
        document_id: roomId,
        action: "delete",
        actor_id: actor.uid,
        actor_role: actor.role,
        details: { ...room },
      });
    });

    return { success: true, error: null };
  } catch (err) {
    return { success: false, error: errorMessage(err, "Failed to delete room") };
  }
}

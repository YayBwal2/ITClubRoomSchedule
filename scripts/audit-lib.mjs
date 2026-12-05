/** Checks used by `audit-firestore.mjs`. Pure functions: they change nothing. */

export function toMinutes(value) {
  const match = String(value ?? "").trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!match) return -1;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const period = match[3]?.toUpperCase();
  if (minutes > 59) return -1;
  if (period) {
    if (hours < 1 || hours > 12) return -1;
    hours = (hours % 12) + (period === "PM" ? 12 : 0);
  }
  return hours > 23 ? -1 : hours * 60 + minutes;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function dayOfWeek(date) {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : DAYS[parsed.getUTCDay()];
}

function overlaps(a, b) {
  const [aStart, aEnd, bStart, bEnd] = [a.start_time, a.end_time, b.start_time, b.end_time].map(toMinutes);
  return Math.min(aStart, aEnd, bStart, bEnd) >= 0 && aStart < bEnd && aEnd > bStart;
}

/** Classes that meet on `date`; same rules as `src/lib/class-dates.ts`. */
function classesOnDate(schedules, date) {
  const meeting = schedules.filter((c) => {
    if (c.status === "cancelled") return false;
    if (c.date) return c.date === date;
    return (
      c.day_of_week === dayOfWeek(date) &&
      (!c.start_date || date >= c.start_date) &&
      (!c.end_date || date <= c.end_date) &&
      !c.skipped_dates?.includes(date)
    );
  });
  const replaced = new Set(
    meeting.filter((c) => c.date).flatMap((c) => c.replaces_class_ids ?? [])
  );
  return meeting.filter((c) => !replaced.has(c.id));
}

/**
 * @param {{profiles: object[], proposals: object[], schedules: object[]}} data
 * @param {string} today "YYYY-MM-DD"
 */
export function findProblems({ profiles, proposals, schedules }, today) {
  const approved = proposals.filter(
    (p) => p.status === "approved" && p.activity_date >= today
  );

  const doubleBookings = [];
  approved.forEach((a, index) => {
    for (const b of approved.slice(index + 1)) {
      if (a.room_id === b.room_id && a.activity_date === b.activity_date && overlaps(a, b)) {
        doubleBookings.push(`${a.activity_date} ${a.room_id}: proposals ${a.id} and ${b.id}`);
      }
    }
    for (const c of classesOnDate(schedules, a.activity_date)) {
      if (c.room_id === a.room_id && overlaps(a, c)) {
        doubleBookings.push(`${a.activity_date} ${a.room_id}: proposal ${a.id} and class ${c.id}`);
      }
    }
  });

  const hiddenTimes = proposals
    .filter(
      (p) =>
        (p.status === "pending" || p.status === "approved") &&
        (toMinutes(p.start_time) !== p.start_minutes || toMinutes(p.end_time) !== p.end_minutes)
    )
    .map((p) => `proposal ${p.id} shows ${p.start_time} - ${p.end_time} but saved different minutes`);

  // Profiles that users created for themselves before access required an Admin.
  const selfCreated = profiles
    .filter((p) => p.created_by === p.id)
    .map((p) => `${p.id} ${p.email} (${p.role}${p.is_active === false ? ", deactivated" : ""})`);

  return { doubleBookings, hiddenTimes, selfCreated };
}

/**
 * Requests whose club name differs from their coordinator account's club, as
 * { id, title, from, to }. Requests by Admins or accounts with no club are left alone.
 */
export function planClubRelabels({ profiles, proposals }) {
  const clubOf = new Map(
    profiles
      .filter((p) => p.role === "coordinator" && String(p.club_name ?? "").trim())
      .map((p) => [p.id, String(p.club_name).trim()])
  );
  return proposals
    .filter((p) => clubOf.has(p.coordinator_id) && p.club_name !== clubOf.get(p.coordinator_id))
    .map((p) => ({ id: p.id, title: p.title, from: p.club_name ?? "", to: clubOf.get(p.coordinator_id) }));
}

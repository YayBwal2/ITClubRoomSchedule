import { test } from "node:test";
import assert from "node:assert/strict";
import { findProblems, toMinutes } from "../scripts/audit-lib.mjs";

test("reads both time formats", () => {
  assert.equal(toMinutes("14:30"), 870);
  assert.equal(toMinutes("02:30 PM"), 870);
  assert.equal(toMinutes("12:00 AM"), 0);
  assert.equal(toMinutes("late"), -1);
});

test("finds double-bookings, hidden times and self-created profiles", () => {
  const event = (id, extra) => ({ id, status: "approved", room_id: "r1", activity_date: "2099-03-02", start_time: "09:00", end_time: "11:00", start_minutes: 540, end_minutes: 660, ...extra });
  const found = findProblems(
    {
      profiles: [{ id: "a", created_by: "a" }, { id: "b", created_by: "seed-script" }],
      proposals: [event("p1"), event("p2", { start_minutes: 0 }), event("p3", { room_id: "r2" }), event("old", { activity_date: "2000-01-01" })],
      schedules: [{ id: "c1", room_id: "r2", day_of_week: "Monday", start_time: "10:00", end_time: "12:00" }],
    },
    "2026-01-01"
  );
  assert.equal(found.doubleBookings.length, 2);
  assert.equal(found.hiddenTimes.length, 1);
  assert.equal(found.selfCreated.length, 1);
});

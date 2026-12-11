import { test } from "node:test";
import assert from "node:assert/strict";
import { findProblems, planClubRelabels, toMinutes } from "../scripts/audit-lib.mjs";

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

test("plans relabelling old requests to their account's club", () => {
  const profiles = [
    { id: "c1", role: "coordinator", club_name: "IT Club" },
    { id: "c2", role: "coordinator", club_name: "" },
    { id: "a1", role: "admin", club_name: "Office" },
  ];
  const proposals = [
    { id: "p1", title: "Myanmar Culture", club_name: "MM", coordinator_id: "c1" },
    { id: "p2", title: "Testing", club_name: "IT Club", coordinator_id: "c1" },
    { id: "p3", title: "No club yet", club_name: "X", coordinator_id: "c2" },
    { id: "p4", title: "By an Admin", club_name: "Y", coordinator_id: "a1" },
  ];
  assert.deepEqual(planClubRelabels({ profiles, proposals }), [
    { id: "p1", title: "Myanmar Culture", from: "MM", to: "IT Club" },
  ]);
});

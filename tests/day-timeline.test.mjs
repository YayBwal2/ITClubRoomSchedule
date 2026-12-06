import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./helpers/fake-app.mjs";

const T = await load("lib/day-timeline");

const at = (start, end, id = `${start}-${end}`) => {
  const minutes = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  return { id, startMinutes: minutes(start), endMinutes: minutes(end) };
};
const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** "start-end:ids", where free segments have no ids */
const lay = (sessions) => {
  const window = T.dayWindow(sessions);
  return T.roomSegments(window, sessions).map((s) => `${clock(s.start)}-${clock(s.end)}:${s.sessions.map((x) => x.id).join(",")}`);
};

test("an empty day is free from 8 AM to 6 PM", () => {
  assert.deepEqual(T.dayWindow([]), { start: 480, end: 1080 });
  assert.deepEqual(lay([]), ["08:00-18:00:"]);
});

test("classes keep their own times, not fixed periods", () => {
  assert.deepEqual(lay([at("09:00", "11:00", "a"), at("11:30", "12:20", "b"), at("14:00", "17:00", "c")]), [
    "08:00-09:00:",
    "09:00-11:00:a",
    "11:00-11:30:",
    "11:30-12:20:b",
    "12:20-14:00:",
    "14:00-17:00:c",
    "17:00-18:00:",
  ]);
});

test("overlapping or back to back sessions share one busy stretch", () => {
  assert.deepEqual(lay([at("09:30", "12:00", "a"), at("10:00", "13:00", "b"), at("13:00", "14:00", "c")]), [
    "08:00-09:30:",
    "09:30-14:00:a,b,c",
    "14:00-18:00:",
  ]);
});

test("gaps too short to book are not offered", () => {
  assert.deepEqual(lay([at("08:20", "11:00", "a"), at("11:20", "18:00", "b")]), ["08:20-11:00:a", "11:20-18:00:b"]);
});

test("the window widens for early and late sessions", () => {
  assert.deepEqual(T.dayWindow([at("07:15", "08:30"), at("17:00", "19:40")]), { start: 420, end: 1200 });
  assert.equal(T.percentAcross({ start: 480, end: 1080 }, 780), 50);
  assert.equal(T.percentAcross({ start: 480, end: 1080 }, 0), 0);
});

test("clock times read naturally", () => {
  assert.equal(T.formatClock(0), "12:00 AM");
  assert.equal(T.formatClock(740), "12:20 PM");
  assert.equal(T.formatClock(1290), "9:30 PM");
});

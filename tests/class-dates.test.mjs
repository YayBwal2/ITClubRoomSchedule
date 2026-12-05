import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, get, load, ok, prop, reset } from "./helpers/fake-app.mjs";

const S = await load("actions/schedules");
const A = await load("actions/admin");
const B = await load("actions/bookings");
const R = await load("actions/rooms");
const D = await load("lib/class-dates");

// Mondays in 2099
const [M1, M2, M3, M4] = ["2099-03-02", "2099-03-09", "2099-03-16", "2099-03-23"];

const input = (o = {}) => ({ room_id: "r1", course_code: "DC", course_title: "Regular", lecturer_name: "L", batch: "B", day_of_week: "Monday", start_time: "09:00", end_time: "11:00", ...o });
const add = async (o) => {
  const res = await S.createClassSchedule(input(o));
  ok(res);
  return res.data.id;
};
const day = async (date) => (await B.getDaySchedule(date)).data.classes.map((c) => c.course_title).sort();
const event = (o = {}) => prop({ activity_date: M2, start_time: "09:00", end_time: "10:00", start_minutes: 540, end_minutes: 600, ...o });

beforeEach(() => {
  reset();
  col("class_schedules").clear();
  col("activity_proposals").clear();
  as("admin");
});

test("a weekly class meets only inside its date range", async () => {
  await add({ start_date: M2, end_date: M3 });
  for (const [date, expected] of [[M1, []], [M2, ["Regular"]], [M3, ["Regular"]], [M4, []]])
    assert.deepEqual(await day(date), expected, date);
  const timetable = await A.getTimetableForDate({ date: M4 });
  assert.equal(timetable.data.length, 0);
  const free = await B.checkRoomAvailability({ room_id: "r1", activity_date: M4, start_time: "09:00", end_time: "10:00" });
  assert.equal(free.data.is_available, true);
  col("activity_proposals").set("p1", event({ activity_date: M4 }));
  ok(await A.reviewActivityProposal("p1", "approved"));
});

test("successive intakes share a slot; overlapping ranges do not", async () => {
  await add({ course_title: "July intake", start_date: "2099-01-01", end_date: M2 });
  await add({ course_title: "Next intake", start_date: M3, end_date: "2099-06-30" });
  fails(await S.createClassSchedule(input({ start_date: M2, end_date: M4 })), /scheduled class "July intake"/);
  fails(await S.createClassSchedule(input({ start_date: M4 })), /scheduled class "Next intake"/);
  // Ranges that overlap only between two Mondays never meet in the same week.
  ok(await S.createClassSchedule(input({ day_of_week: "Monday", start_date: "2099-07-01" })));
});

test("date ranges are validated", async () => {
  fails(await S.createClassSchedule(input({ start_date: M3, end_date: M2 })), /on or after/);
  fails(await S.createClassSchedule(input({ start_date: "2099-03-03", end_date: "2099-03-05" })), /No Monday/);
  fails(await S.createClassSchedule(input({ start_date: "soon" })), /Start date/);
  fails(await S.createClassSchedule(input({ date: M2, end_date: M3 })), /single date/);
  fails(await S.createClassSchedule(input({ replace_regular: true })), /Choose the date/);
});

test("extending a range is refused when it would clash", async () => {
  const first = await add({ course_title: "First", end_date: M2 });
  await add({ course_title: "Second", start_date: M3 });
  fails(await S.updateClassSchedule(first, { end_date: M3 }), /scheduled class "Second"/);
  fails(await S.updateClassSchedule(first, { end_date: "" }), /scheduled class "Second"/);
  ok(await S.updateClassSchedule(first, { start_date: M1, end_date: M1 }));
});

test("a one-day class replaces the regular class for that day only", async () => {
  const regular = await add();
  fails(await S.createClassSchedule(input({ course_title: "Exam", date: M2 })), /skip or replace/);
  const exam = await add({ course_title: "Exam", date: M2, replace_regular: true });
  assert.deepEqual(get("class_schedules", exam).replaces_class_ids, [regular]);
  assert.deepEqual(await day(M2), ["Exam"]);
  assert.deepEqual(await day(M3), ["Regular"]);
  // Editing it keeps the replacement and does not clash with the replaced class.
  ok(await S.updateClassSchedule(exam, { lecturer_name: "Other" }));
  ok(await S.updateClassSchedule(exam, { end_time: "10:30", replace_regular: true }));
  assert.deepEqual(await day(M2), ["Exam"]);
  ok(await A.cancelClassSchedule(exam));
  assert.deepEqual(await day(M2), ["Regular"]);
  ok(await S.updateClassSchedule(exam, { status: "active" }));
  assert.deepEqual(await day(M2), ["Exam"]);
});

test("replacing needs a regular class, and cannot override an event", async () => {
  await add();
  fails(await S.createClassSchedule(input({ date: M2, start_time: "14:00", end_time: "15:00", replace_regular: true })), /nothing to replace/);
  col("class_schedules").clear();
  await add({ start_date: M3 });
  fails(await S.createClassSchedule(input({ date: M2, replace_regular: true })), /nothing to replace/);
});

test("moving a replacement brings the regular class back", async () => {
  await add();
  const exam = await add({ course_title: "Exam", date: M2, replace_regular: true });
  fails(await S.updateClassSchedule(exam, { replace_regular: false }), /would meet again/);
  ok(await S.updateClassSchedule(exam, { date: M3, replace_regular: true }));
  assert.deepEqual(await day(M2), ["Regular"]);
  assert.deepEqual(await day(M3), ["Exam"]);
  ok(await S.updateClassSchedule(exam, { start_time: "14:00", end_time: "15:00", replace_regular: false }));
  assert.deepEqual(await day(M3), ["Exam", "Regular"]);
});

test("a replacement cannot be removed while the freed time is booked", async () => {
  const regular = await add();
  const short = await add({ course_title: "Short exam", date: M2, end_time: "09:30", replace_regular: true });
  col("activity_proposals").set("p1", event({ start_time: "10:00", end_time: "11:00", start_minutes: 600, end_minutes: 660 }));
  ok(await A.reviewActivityProposal("p1", "approved"));
  fails(await A.cancelClassSchedule(short), /cannot return/);
  fails(await S.updateClassSchedule(short, { status: "cancelled" }), /cannot return/);
  assert.equal(get("class_schedules", short).status, "active");
  ok(await A.skipClassDate(regular, M2));
  ok(await A.cancelClassSchedule(short));
});

test("skipping a date frees the room for an event, and restoring checks it", async () => {
  const regular = await add();
  col("activity_proposals").set("p1", event());
  fails(await A.reviewActivityProposal("p1", "approved"), /scheduled class/);
  ok(await A.skipClassDate(regular, M2));
  assert.deepEqual(await day(M2), []);
  ok(await A.reviewActivityProposal("p1", "approved"));
  fails(await A.restoreClassDate(regular, M2), /already booked/);
  // An unrelated edit still works while the date is skipped.
  ok(await S.updateClassSchedule(regular, { end_time: "11:30" }));
  col("activity_proposals").clear();
  ok(await A.restoreClassDate(regular, M2));
  assert.deepEqual(await day(M2), ["Regular"]);
});

test("only admins skip dates, and only real class dates", async () => {
  const regular = await add({ end_date: M3 });
  for (const role of ["sse", "coordinator", null]) {
    as(role);
    fails(await A.skipClassDate(regular, M2), role ? /Forbidden/ : /Unauthorized/);
    fails(await A.restoreClassDate(regular, M2), role ? /Forbidden/ : /Unauthorized/);
  }
  as("admin");
  fails(await A.skipClassDate(regular, "2099-03-03"), /does not meet/);
  fails(await A.skipClassDate(regular, M4), /does not meet/);
  fails(await A.skipClassDate(regular, "2000-01-03"), /passed/);
  fails(await A.restoreClassDate(regular, M2), /not skipped/);
  ok(await A.skipClassDate(regular, M2));
  fails(await A.skipClassDate(regular, M2), /already skipped/);
  const oneOff = await add({ date: M4 });
  fails(await A.skipClassDate(oneOff, M4), /weekly class/);
});

test("turning a class into a one-off drops weekly settings", async () => {
  const id = await add({ start_date: M1, end_date: M4 });
  ok(await A.skipClassDate(id, M2));
  ok(await S.updateClassSchedule(id, { date: M3 }));
  const saved = get("class_schedules", id);
  for (const key of ["start_date", "end_date", "skipped_dates"]) assert.equal(key in saved, false, key);
});

test("finished classes do not block deleting a room", async () => {
  await add({ room_id: "r2", end_date: "2099-12-31" });
  fails(await R.deleteRoom("r2"), /1 active class/);
  col("class_schedules").clear();
  col("class_schedules").set("old", { ...input({ room_id: "r2" }), status: "active", end_date: "2000-01-01" });
  ok(await R.deleteRoom("r2"));
});

test("weekly classes share a date only when both meet that week", () => {
  const none = new Set();
  const share = (a, b) => D.weeklyClassesShareADate("Monday", a, b, "2099-01-01");
  assert.equal(share({ missed: none }, { missed: none }), true);
  assert.equal(share({ end_date: M1, missed: none }, { start_date: M2, missed: none }), false);
  assert.equal(share({ start_date: M2, end_date: M2, missed: new Set([M2]) }, { missed: none }), false);
  assert.equal(share({ missed: new Set([M1, M2]) }, { missed: none }), true);
});

test("a week runs Monday to Sunday, across months and years", () => {
  const week = D.weekOf("2026-12-02"); // a Wednesday
  assert.equal(week.length, 7);
  assert.deepEqual([week[0], week[6]], ["2026-11-30", "2026-12-06"]);
  assert.equal(D.weekOf("2026-12-06")[0], "2026-11-30");
  assert.equal(D.weekOf("2027-01-01")[0], "2026-12-28");
});

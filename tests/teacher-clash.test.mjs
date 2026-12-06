import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, load, ok, reset } from "./helpers/fake-app.mjs";

const S = await load("actions/schedules");
const A = await load("actions/admin");
const P = await load("lib/class-periods");

// Mondays in 2099
const [M1, M2, M3, M4] = ["2099-03-02", "2099-03-09", "2099-03-16", "2099-03-23"];
const BUSY = /is already teaching/;

const input = (o = {}) => ({ room_id: "r1", course_code: "DC", course_title: "Regular", lecturer_name: "Daw Aye Aye", batch: "B", day_of_week: "Monday", start_time: "09:00", end_time: "11:00", ...o });
const add = async (o) => {
  const res = await S.createClassSchedule(input(o));
  ok(res);
  return res.data.id;
};
/** The same teacher, wanted in the second room. */
const elsewhere = (o = {}) => S.createClassSchedule(input({ room_id: "r2", course_title: "Second", ...o }));

beforeEach(() => {
  reset();
  col("class_schedules").clear();
  col("activity_proposals").clear();
  col("rooms").set("r2", { ...col("rooms").get("r1"), name: "Room 2" });
  as("admin");
});

test("a teacher cannot be in two rooms at once", async () => {
  await add();
  fails(await elsewhere({ start_time: "10:00", end_time: "12:00" }), BUSY);
  fails(await elsewhere({ lecturer_name: "  daw  AYE aye " }), BUSY);
  fails(await elsewhere({ date: M2 }), BUSY);
});

test("other times, days, teachers and unnamed teachers are allowed", async () => {
  await add();
  ok(await elsewhere({ start_time: "11:00", end_time: "13:00" }));
  ok(await elsewhere({ day_of_week: "Tuesday" }));
  ok(await elsewhere({ lecturer_name: "U Ba" }));
  await add({ lecturer_name: "TBA", start_time: "14:00", end_time: "16:00" });
  ok(await elsewhere({ lecturer_name: "tba", start_time: "14:00", end_time: "16:00" }));
});

test("dates the first class does not meet leave the teacher free", async () => {
  const id = await add({ start_date: M1, end_date: M3 });
  ok(await elsewhere({ start_date: M4 }));
  ok(await A.skipClassDate(id, M2));
  ok(await elsewhere({ date: M2 }));
  fails(await A.restoreClassDate(id, M2), BUSY);
});

test("cancelled and replaced classes leave the teacher free", async () => {
  const id = await add();
  const cover = await add({ date: M2, lecturer_name: "U Ba", course_title: "Cover", replace_regular: true });
  ok(await elsewhere({ date: M2 }));
  // Removing the cover would put the teacher in both rooms.
  fails(await A.cancelClassSchedule(cover), BUSY);
  ok(await A.cancelClassSchedule(id));
  ok(await elsewhere({ date: M3 }));
});

test("changing only the teacher is checked, and so is reactivating", async () => {
  await add();
  const other = await elsewhere({ lecturer_name: "U Ba" });
  ok(other);
  fails(await S.updateClassSchedule(other.data.id, { lecturer_name: "Daw Aye Aye" }), BUSY);
  ok(await S.updateClassSchedule(other.data.id, { status: "cancelled" }));
  ok(await S.updateClassSchedule(other.data.id, { lecturer_name: "Daw Aye Aye" }));
  fails(await S.updateClassSchedule(other.data.id, { status: "active" }), BUSY);
});

test("saving a class again does not clash with itself", async () => {
  const id = await add();
  ok(await S.updateClassSchedule(id, { start_time: "09:30" }));
});

test("the three periods sit between 9 AM and 4 PM without overlapping", () => {
  const times = P.CLASS_PERIODS.flatMap((p) => [p.start, p.end]);
  assert.equal(times.length, 6);
  assert.deepEqual(times, [...times].sort());
  assert.ok(times[0] >= "09:00" && times.at(-1) <= "16:00");
});

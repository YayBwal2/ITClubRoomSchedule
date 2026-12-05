import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, get, load, ok, reset } from "./helpers/fake-app.mjs";

const S = await load("actions/schedules");
const A = await load("actions/admin");
const H = await load("actions/history");

// Mondays in 2099
const M2 = "2099-03-09";
const tick = () => new Promise((r) => setTimeout(r, 3));
const input = (o = {}) => ({ room_id: "r1", course_code: "DC", course_title: "Databases", lecturer_name: "TBA", batch: "B-12", day_of_week: "Monday", start_time: "09:00", end_time: "11:00", ...o });
const add = async (o) => {
  const res = await S.createClassSchedule(input(o));
  ok(res);
  await tick();
  return res.data.id;
};
const history = async () => {
  const res = await H.getClassHistory();
  ok(res);
  return res.data;
};
const latest = async () => (await history())[0];

beforeEach(() => {
  reset();
  col("class_schedules").clear();
  col("activity_proposals").clear();
  col("audit_logs").clear();
  as("admin");
});

test("an edit shows before and after, and undo puts it back", async () => {
  const id = await add();
  ok(await S.updateClassSchedule(id, { lecturer_name: "Daw Aye Aye", start_time: "09:30" }));
  await tick();
  const entry = await latest();
  assert.equal(entry.what, "Edited");
  assert.deepEqual(entry.changes, ["Lecturer: TBA → Daw Aye Aye", "Starts: 9:00 AM → 9:30 AM"]);
  assert.equal(entry.canUndo, true);
  ok(await H.undoClassChange(entry.id));
  assert.equal(get("class_schedules", id).lecturer_name, "TBA");
  assert.equal(get("class_schedules", id).start_time, "09:00");
  // The entry is marked, and cannot be undone twice.
  const undone = (await history()).find((e) => e.id === entry.id);
  assert.ok(undone.undoneAt);
  fails(await H.undoClassChange(entry.id), /Already undone/);
});

test("adding, cancelling and skipping a date can each be undone", async () => {
  const id = await add();
  ok(await H.undoClassChange((await latest()).id));
  assert.equal(get("class_schedules", id).status, "cancelled");
  await tick();
  // Undoing that cancel brings the class back.
  ok(await H.undoClassChange((await latest()).id));
  assert.equal(get("class_schedules", id).status, "active");
  await tick();
  ok(await A.skipClassDate(id, M2));
  await tick();
  const skip = await latest();
  assert.equal(skip.what, "Skipped a date");
  ok(await H.undoClassChange(skip.id));
  assert.deepEqual(get("class_schedules", id).skipped_dates, []);
});

test("a deleted class comes back, cancelled", async () => {
  const id = await add();
  ok(await A.cancelClassSchedule(id));
  await tick();
  ok(await A.deleteClassSchedule(id));
  await tick();
  const entry = await latest();
  assert.equal(entry.what, "Deleted");
  assert.equal(entry.classTitle, "Databases");
  ok(await H.undoClassChange(entry.id));
  assert.equal(get("class_schedules", id).status, "cancelled");
  assert.equal(get("class_schedules", id).course_title, "Databases");
});

test("an older change cannot be undone over a newer one, or into a clash", async () => {
  const id = await add();
  ok(await S.updateClassSchedule(id, { start_time: "09:30" }));
  await tick();
  const first = await latest();
  ok(await S.updateClassSchedule(id, { lecturer_name: "U Ba" }));
  await tick();
  assert.equal((await history()).find((e) => e.id === first.id).canUndo, false);
  fails(await H.undoClassChange(first.id), /Changed again since/);

  // Moving a class away, then filling its old time, makes the undo a clash.
  const moved = await add({ course_title: "Networks", start_time: "14:00", end_time: "16:00" });
  ok(await S.updateClassSchedule(moved, { start_time: "12:00", end_time: "13:00" }));
  await tick();
  const move = await latest();
  await add({ course_title: "Taken", start_time: "14:00", end_time: "16:00" });
  fails(await H.undoClassChange(move.id), /scheduled class/);
});

test("only timetable editors see history or undo", async () => {
  await add();
  const entry = await latest();
  as("coordinator");
  fails(await H.getClassHistory(), /Forbidden/);
  fails(await H.undoClassChange(entry.id), /Forbidden/);
  as("sse");
  fails(await H.getClassHistory(), /Forbidden/);
});

test("changes saved before History kept versions are listed but not undoable", async () => {
  const id = await add();
  col("audit_logs").set("old", { collection: "class_schedules", document_id: id, action: "update", actor_id: "x", actor_role: "admin", details: { changes: { batch: "B-99" } }, created_at: "2100-01-01T00:00:00Z" });
  const entry = await latest();
  assert.equal(entry.id, "old");
  assert.equal(entry.canUndo, false);
  assert.match(entry.undoNote, /before History kept earlier versions/);
});

test("a class brought back from a delete explains itself instead of offering a broken undo", async () => {
  const id = await add();
  ok(await A.cancelClassSchedule(id));
  await tick();
  ok(await A.deleteClassSchedule(id));
  await tick();
  ok(await H.undoClassChange((await latest()).id));
  await tick();
  const back = await latest();
  assert.equal(back.what, "Brought back");
  assert.equal(back.canUndo, false);
  assert.match(back.undoNote, /Reactivate/);
  // Its earlier cancel can still be undone: that reactivates it.
  const cancel = (await history()).find((e) => e.what === "Cancelled");
  assert.equal(cancel.canUndo, true);
  ok(await H.undoClassChange(cancel.id));
  assert.equal(get("class_schedules", id).status, "active");
});

test("undoing a cancel keeps edits made while the class was cancelled", async () => {
  const id = await add();
  ok(await A.cancelClassSchedule(id));
  await tick();
  const cancel = await latest();
  ok(await S.updateClassSchedule(id, { lecturer_name: "Daw Mya" }));
  await tick();
  ok(await H.undoClassChange(cancel.id));
  assert.equal(get("class_schedules", id).status, "active");
  assert.equal(get("class_schedules", id).lecturer_name, "Daw Mya");
  await tick();
  assert.equal((await latest()).what, "Reactivated");
});

test("a class SSE is told that only an Admin can bring back a deleted class", async () => {
  const id = await add();
  ok(await A.cancelClassSchedule(id));
  await tick();
  ok(await A.deleteClassSchedule(id));
  await tick();
  as("sse");
  globalThis.__actor.profile.sse_duties = ["class"];
  const entry = await latest();
  assert.equal(entry.what, "Deleted");
  assert.equal(entry.canUndo, false);
  assert.match(entry.undoNote, /Only an Admin/);
  fails(await H.undoClassChange(entry.id), /Only an Admin/);
});

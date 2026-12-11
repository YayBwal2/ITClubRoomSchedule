import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { FUT, as, cls, col, fails, get, load, ok, prop, reset, room } from "./helpers/fake-app.mjs";

const A = await load("actions/admin");
const R = await load("actions/rooms");
const S = await load("actions/schedules");
const B = await load("actions/bookings");
const P = await load("actions/profiles");

beforeEach(() => {
  reset();
  as("admin");
});

test("writes are admin only", async () => {
  for (const role of ["sse", "coordinator", null]) { as(role);
    for (const call of [() => A.reviewActivityProposal("p1", "approved"), () => A.updateBookingStatus("p1", "rejected", "x"),
      () => A.cancelClassSchedule("c1"), () => A.deleteClassSchedule("c1"), () => R.createRoom(room({ name: "N" })),
      () => R.updateRoom("r1", { capacity: 5 }), () => R.deleteRoom("r2")])
      fails(await call(), role ? /Forbidden/ : /Unauthorized/); }
  assert.equal(get("activity_proposals", "p1").status, "pending"); assert.equal(col("audit_logs").size, 0); assert.equal(col("rooms").size, 2);
});
test("views allow admin and sse only", async () => {
  const calls = [() => A.getPendingProposals(), () => A.getPendingBookings(), () => A.getProposalsForReview(), () => A.getProposalForReview("p1"),
    () => A.getTimetableForDate({ date: FUT }), () => A.getClassScheduleDirectory(), () => R.getRoomDirectory()];
  for (const role of ["admin", "sse"]) { as(role); for (const c of calls) ok(await c()); }
  for (const role of ["coordinator", null]) { as(role); for (const c of calls) fails(await c(), role ? /Forbidden/ : /Unauthorized/); }
  as("coordinator"); ok(await R.getRooms());
});
test("approve", async () => { ok(await A.reviewActivityProposal("p1", "approved", "ignored"));
  const p = get("activity_proposals", "p1"); assert.equal(p.status, "approved"); assert.equal(p.rejection_reason, null); assert.equal(p.reviewed_by, "u-admin");
  assert.equal([...col("audit_logs").values()][0].action, "approve"); });
test("reject needs reason", async () => {
  for (const r of [undefined, "", "   ", 5]) fails(await A.reviewActivityProposal("p1", "rejected", r), /reason/);
  fails(await A.reviewActivityProposal("p1", "rejected", "a".repeat(501)), /500/);
  ok(await A.reviewActivityProposal("p1", "rejected", "  Exams  ")); assert.equal(get("activity_proposals", "p1").rejection_reason, "Exams"); });
test("invalid decision / id", async () => { for (const s of ["pending", "cancelled", "x"]) fails(await A.reviewActivityProposal("p1", s), /Invalid decision/);
  for (const id of ["", "a/b", null]) fails(await A.reviewActivityProposal(id, "approved"), /Invalid proposal ID/);
  fails(await A.reviewActivityProposal("nope", "approved"), /not found/); });
test("only pending reviewable", async () => { for (const s of ["approved", "rejected", "cancelled"]) { col("activity_proposals").set("p1", prop({ status: s }));
  fails(await A.reviewActivityProposal("p1", "approved"), /Only pending/); fails(await A.reviewActivityProposal("p1", "rejected", "r"), /Only pending/); } });
test("past date: no approve, can reject", async () => { col("activity_proposals").set("p1", prop({ activity_date: "2000-01-03" }));
  fails(await A.reviewActivityProposal("p1", "approved"), /passed/); ok(await A.reviewActivityProposal("p1", "rejected", "late")); });
test("approve blocked by overlap, class, capacity, maintenance", async () => {
  col("activity_proposals").set("p2", prop({ status: "approved", start_minutes: 600, end_minutes: 720 })); fails(await A.reviewActivityProposal("p1", "approved"), /already booked/);
  reset(); col("class_schedules").set("c2", cls({ start_minutes: 600, end_minutes: 700 })); fails(await A.reviewActivityProposal("p1", "approved"), /scheduled class/);
  reset(); col("activity_proposals").set("p1", prop({ expected_attendees: 41 })); fails(await A.reviewActivityProposal("p1", "approved"), /seats up to/);
  reset(); col("rooms").set("r1", room({ status: "maintenance" })); fails(await A.reviewActivityProposal("p1", "approved"), /maintenance/);
  assert.equal(get("activity_proposals", "p1").status, "pending"); });
test("filters", async () => { col("activity_proposals").set("p2", prop({ status: "approved", campus: "C2" }));
  assert.equal((await A.getProposalsForReview({ campus: "C2" })).data.length, 1); assert.equal((await A.getPendingProposals()).data.length, 1);
  fails(await A.getProposalsForReview({ status: "bad" }), /Invalid/); });
test("timetable", async () => {
  col("class_schedules").set("c2", cls({ status: "cancelled" })); col("class_schedules").set("c3", cls({ date: "2099-03-09" }));
  col("class_schedules").set("c4", cls({ date: FUT, start_minutes: 480 })); col("activity_proposals").set("p3", prop({ status: "rejected" }));
  const { data } = await A.getTimetableForDate({ date: FUT }); assert.deepEqual(data.map((s) => s.id), ["c4", "p1", "c1"]);
  assert.equal((await A.getTimetableForDate({ date: FUT, campus: "Z" })).data.length, 0); fails(await A.getTimetableForDate({ date: "x" }), /valid date/); });
test("cancel then delete class", async () => { fails(await A.deleteClassSchedule("c1"), /Cancel this class/);
  ok(await A.cancelClassSchedule("c1")); assert.equal(get("class_schedules", "c1").status, "cancelled"); fails(await A.cancelClassSchedule("c1"), /already/);
  assert.equal((await A.getClassScheduleDirectory()).data.length, 1); ok(await A.deleteClassSchedule("c1")); assert.equal(get("class_schedules", "c1"), undefined); });
test("create room validation", async () => {
  for (const bad of [{ name: " " }, { capacity: 0 }, { capacity: 1.5 }, { floor: "1" }, { status: "gone" }, { has_ac: "yes" }, { notes: 3 }, { campus: undefined }])
    fails(await R.createRoom(room({ name: "New", ...bad })), /./);
  fails(await R.createRoom(room({ name: "room 1" })), /already exists/); fails(await R.createRoom(room({ name: "N", id: "r1" })), /already exists/);
  fails(await R.createRoom(room({ name: "N", id: "a/b" })), /Room ID/);
  const res = await R.createRoom(room({ name: " New ", created_by: "evil", extra: 1 })); ok(res); assert.equal(res.data.name, "New"); assert.equal(res.data.created_by, "u-admin"); assert.equal("extra" in res.data, false); });
test("update ignores protected fields, validates", async () => { fails(await R.updateRoom("r1", { id: "z", created_by: "evil" }), /No room changes/);
  fails(await R.updateRoom("r1", { capacity: -1 }), /Capacity/); fails(await R.updateRoom("r1", { name: "ROOM 2" }), /already exists/); fails(await R.updateRoom("zz", { floor: 2 }), /not found/);
  ok(await R.updateRoom("r1", { floor: 2, extra: 1 })); assert.equal("extra" in get("rooms", "r1"), false); });
test("rename propagates", async () => { ok(await R.updateRoom("r1", { name: "Lab", campus: "C2" }));
  for (const [c, id] of [["activity_proposals", "p1"], ["class_schedules", "c1"]]) { assert.equal(get(c, id).room_name, "Lab"); assert.equal(get(c, id).campus, "C2"); } });
test("affected bookings", async () => { col("activity_proposals").set("old", prop({ activity_date: "2000-01-01" }));
  let r = await R.updateRoom("r1", { capacity: 5 }); assert.deepEqual(r.affectedBookings.map((p) => p.id), ["p1"]);
  r = await R.updateRoom("r1", { capacity: 100 }); assert.equal(r.affectedBookings.length, 0);
  r = await R.updateRoom("r1", { status: "maintenance" }); assert.deepEqual(r.affectedBookings.map((p) => p.id), ["p1"]);
  assert.equal(get("activity_proposals", "p1").status, "pending");
  assert.equal((await R.getRoomDirectory({ status: "maintenance" })).data.length, 1); });
test("delete room", async () => { fails(await R.deleteRoom("r1"), /1 active class\(es\) and 1 upcoming/);
  ok(await A.cancelClassSchedule("c1")); ok(await A.reviewActivityProposal("p1", "rejected", "closing")); ok(await R.deleteRoom("r1")); assert.equal(get("rooms", "r1"), undefined); });
const input = (o = {}) => ({ room_id: "r1", course_code: "DC", course_title: "New", lecturer_name: "L", batch: "B", day_of_week: "Monday", start_time: "09:30", end_time: "10:30", ...o });
const approved = (o = {}) => col("activity_proposals").set("p1", prop({ status: "approved", ...o }));
test("schedule writes admin only", async () => { for (const role of ["sse", "coordinator", null]) { as(role);
  fails(await S.createClassSchedule(input()), role ? /Forbidden/ : /Unauthorized/); fails(await S.updateClassSchedule("c1", { batch: "z" }), role ? /Forbidden/ : /Unauthorized/); } });
test("weekly class blocked by upcoming approved event", async () => { approved();
  fails(await S.createClassSchedule(input()), /already booked/); assert.equal(col("class_schedules").size, 1);
  ok(await S.createClassSchedule(input({ day_of_week: "Tuesday" }))); ok(await S.createClassSchedule(input({ room_id: "r2" })));
  ok(await S.createClassSchedule(input({ start_time: "11:00", end_time: "12:00" }))); });
test("weekly class ignores past and non-approved events", async () => { approved({ activity_date: "2000-01-03" }); col("activity_proposals").set("p2", prop());
  const r = await S.createClassSchedule(input()); ok(r); assert.equal("date" in get("class_schedules", r.data.id), false); });
test("moving or reactivating a weekly class checks events", async () => { approved();
  fails(await S.updateClassSchedule("c1", { start_time: "10:00", end_time: "11:00" }), /already booked/);
  col("class_schedules").set("c2", cls({ status: "cancelled", start_minutes: 540, end_minutes: 600, start_time: "09:00", end_time: "10:00" }));
  fails(await S.updateClassSchedule("c2", { status: "active" }), /already booked/); });
test("text edit and cancel still allowed on a clashing class", async () => { approved({ start_minutes: 780, end_minutes: 840 });
  ok(await S.updateClassSchedule("c1", { lecturer_name: "New L" })); ok(await S.updateClassSchedule("c1", { status: "cancelled" })); });
test("dated class", async () => { approved();
  fails(await S.createClassSchedule(input({ date: FUT })), /already booked/);
  fails(await S.createClassSchedule(input({ date: FUT, day_of_week: "Tuesday" })), /is a Monday/);
  const r = await S.createClassSchedule(input({ date: "2099-03-09" })); ok(r);
  fails(await S.updateClassSchedule(r.data.id, { day_of_week: "Friday" }), /is a Monday/);
  ok(await S.updateClassSchedule(r.data.id, { date: "2099-03-10" })); assert.equal(get("class_schedules", r.data.id).day_of_week, "Tuesday");
  fails(await S.updateClassSchedule(r.data.id, { date: "" , day_of_week: "Monday"}), /already booked/);
  ok(await S.updateClassSchedule(r.data.id, { date: "" })); assert.equal("date" in get("class_schedules", r.data.id), false); });
test("moving a class resyncs room details", async () => { col("rooms").set("r3", room({ name: "Lab", campus: "C2" }));
  ok(await S.updateClassSchedule("c1", { room_id: "r3", room_name: "fake", campus: "fake" }));
  assert.equal(get("class_schedules", "c1").room_name, "Lab"); assert.equal(get("class_schedules", "c1").campus, "C2");
  fails(await S.updateClassSchedule("c1", { room_id: "nope" }), /does not exist/);
  ok(await S.updateClassSchedule("c1", { status: "cancelled" })); ok(await S.updateClassSchedule("c1", { room_id: "r2" }));
  assert.equal(get("class_schedules", "c1").room_name, "Room 2"); });
test("schedule input validation", async () => {
  for (const bad of [{ start_time: "x" }, { end_time: "09:00" }, { day_of_week: "Funday" }, { date: "2099-02-31" }, { status: "gone" }, { batch: " " }, { room_id: "a/b" }, { course_code: undefined }])
    fails(await S.createClassSchedule(input(bad)), /./);
  fails(await S.updateClassSchedule("c1", { end_time: "12:00" }), /end time/); fails(await S.updateClassSchedule("c1", { created_by: "evil", extra: 1 }), /No class changes/);
  ok(await S.updateClassSchedule("c1", { batch: "B2", extra: 1, start_minutes: 0 })); const c = get("class_schedules", "c1");
  assert.equal("extra" in c, false); assert.equal(c.start_minutes, 780);
  const r = await S.createClassSchedule(input({ start_minutes: 0, id: "evil", extra: 1 })); ok(r); assert.equal(r.data.start_minutes, 570); assert.notEqual(r.data.id, "evil"); assert.equal("extra" in r.data, false); });
const submit = (o = {}) => B.createActivityProposal({ title: "Probe", club_name: "Club", description: "probe", expected_attendees: 5, room_id: "r1", activity_date: FUT, start_time: "09:00", end_time: "17:00", ...o });
const booked = () => col("activity_proposals").set("p0", prop({ status: "approved", start_time: "09:00", end_time: "17:00", start_minutes: 540, end_minutes: 1020 }));
const hidden = { start_minutes: 0, end_minutes: 1 };
test("submit ignores hidden minutes", async () => { booked(); as("coordinator"); fails(await submit(hidden), /unavailable/);
  const r = await submit({ room_id: "r2", ...hidden }); ok(r); assert.equal(r.data.start_minutes, 540); assert.equal(r.data.end_minutes, 1020); });
test("edit ignores hidden minutes", async () => { booked(); as("coordinator"); col("activity_proposals").set("p1", prop({ coordinator_id: "u-coordinator" }));
  fails(await B.updateActivityProposal("p1", { title: "Probe", club_name: "Club", description: "probe", expected_attendees: 5, room_id: "r1", activity_date: FUT, start_time: "09:00", end_time: "17:00", ...hidden }), /unavailable/); });
test("approval ignores hidden minutes on direct write", async () => { booked(); col("activity_proposals").set("p1", prop({ start_time: "09:00", end_time: "17:00", ...hidden }));
  fails(await A.reviewActivityProposal("p1", "approved"), /already booked/); assert.equal(get("activity_proposals", "p1").status, "pending"); });
test("approval heals minutes", async () => { col("activity_proposals").set("p1", prop({ start_time: "09:00", end_time: "10:00", ...hidden }));
  ok(await A.reviewActivityProposal("p1", "approved")); assert.equal(get("activity_proposals", "p1").start_minutes, 540); assert.equal(get("activity_proposals", "p1").end_minutes, 600); });
test("already saved hidden record still blocks", async () => { col("activity_proposals").set("p0", prop({ status: "approved", start_time: "09:00", end_time: "17:00", ...hidden }));
  as("coordinator"); fails(await submit(), /unavailable/); fails(await S.createClassSchedule(input()), /Forbidden/); as("admin"); fails(await S.createClassSchedule(input()), /already booked/);
  const a = await B.checkRoomAvailability({ room_id: "r1", activity_date: FUT, start_time: "09:00", end_time: "10:00" }); assert.equal(a.data.is_available, false); });
test("approval refuses bad times, dates, rooms", async () => {
  for (const [bad, re] of [[{ start_time: "late" }, /invalid time/], [{ start_time: 900 }, /invalid time/], [{ start_time: "12:00", end_time: "09:00" }, /invalid time/],
    [{ activity_date: FUT + " " }, /invalid activity date/], [{ activity_date: "2099-02-31" }, /invalid activity date/], [{ room_name: "Room 2" }, /does not match/], [{ campus: "C9" }, /does not match/]]) {
    col("activity_proposals").set("p1", prop({ ...bad, start_minutes: 540, end_minutes: 660, ...bad }));
    fails(await A.reviewActivityProposal("p1", "approved"), re); assert.equal(get("activity_proposals", "p1").status, "pending"); }
  ok(await A.reviewActivityProposal("p1", "rejected", "bad data")); });
test("submit refuses padded or impossible date", async () => { as("coordinator"); fails(await submit({ activity_date: "2099-02-31" }), /valid activity date/); });
test("legacy createBooking", async () => { as("coordinator"); const r = await B.createBooking({ room_id: "r1", title: "Legacy", start_time: "2099-03-02T14:00:00Z", end_time: "2099-03-02T15:00:00Z" }); ok(r); });

test("coordinators get only public fields of others' events", async () => {
  col("activity_proposals").set("other", prop({ status: "approved", coordinator_id: "x", organizer_phone: "1", organizer_email: "o@example.test", expected_budget: "1", suppliers: [{ name: "s", phone: "1" }] }));
  col("activity_proposals").set("mine", prop({ status: "approved", coordinator_id: "u-coordinator", organizer_phone: "2" }));
  as("coordinator");
  const { data } = await B.getActivityProposals();
  const other = data.find((p) => p.id === "other");
  for (const key of ["organizer_phone", "organizer_email", "expected_budget", "suppliers"]) assert.equal(other[key], undefined);
  assert.equal(other.coordinator_id, "");
  assert.equal(data.find((p) => p.id === "mine").organizer_phone, "2");
});

test("review is refused when the proposal changed after it was opened", async () => {
  col("activity_proposals").set("p1", prop({ updated_at: "v2" }));
  fails(await A.reviewActivityProposal("p1", "approved", undefined, "v1"), /changed after you opened/);
  ok(await A.reviewActivityProposal("p1", "approved", undefined, "v2"));
});

test("a past one-off class does not block a weekly class", async () => {
  col("class_schedules").set("old", cls({ date: "2000-01-03", start_minutes: 540, end_minutes: 600 }));
  ok(await S.createClassSchedule({ room_id: "r1", course_code: "DC", course_title: "New", lecturer_name: "L", batch: "B", day_of_week: "Monday", start_time: "09:00", end_time: "10:00" }));
});

test("profile input is validated", async () => {
  col("profiles").set("me", { role: "coordinator" });
  as("coordinator", "me");
  col("profiles").set("me", { role: "coordinator", club_name: "Chess Club" });
  for (const bad of [{ full_name: "a".repeat(121) }, { full_name: " " }, { full_name: "A", phone_number: 5 }])
    fails(await P.updateOwnProfile(bad), /characters/);
  // The club is set by an Admin: one sent here is ignored.
  ok(await P.updateOwnProfile({ full_name: " A ", club_name: "Other Club" }));
  assert.equal(get("profiles", "me").full_name, "A");
  assert.equal(get("profiles", "me").club_name, "Chess Club");
});

test("people change their own name and phone, and nothing else", async () => {
  for (const role of ["coordinator", "sse", "admin"]) {
    col("profiles").set("me", { role, email: "me@school.test", is_active: true, full_name: "Old", phone_number: "1" });
    as(role, "me");
    const res = await P.updateOwnProfile({ full_name: "Aye Aye", phone_number: " 09 123 ", role: "admin", email: "x@x.test", is_active: false, must_change_password: true });
    ok(res);
    const saved = { ...get("profiles", "me") };
    delete saved.updated_at;
    delete saved.updated_by;
    assert.deepEqual(saved, { role, email: "me@school.test", is_active: true, full_name: "Aye Aye", phone_number: "09 123" });
    assert.equal(res.data.full_name, "Aye Aye");
    // An empty phone box removes the number.
    ok(await P.updateOwnProfile({ full_name: "Aye Aye", phone_number: "" }));
    assert.equal(get("profiles", "me").phone_number, null);
  }
});

test("admins cannot remove their own access or set unknown roles", async () => {
  col("profiles").set("u-admin", { role: "admin" });
  fails(await P.adminUpdateUserRole("u-admin", "coordinator"), /your own Admin access/);
  fails(await P.adminUpdateUserRole("u-admin", "admin", false), /your own Admin access/);
  fails(await P.adminUpdateUserRole("u-admin", "owner"), /valid role/);
});

test("repeated submissions are rate limited", async () => {
  as("coordinator", "spammer");
  let last;
  for (let i = 0; i < 21; i++) last = await B.createActivityProposal({});
  fails(last, /Too many requests/);
});

test("internal errors are not sent to the browser", async () => {
  const { errorMessage } = await load("lib/firebase/action-helpers");
  const log = console.error; console.error = () => {};
  try {
    assert.equal(errorMessage(Object.assign(new Error("index URL"), { code: 9 }), "Failed"), "Failed");
    assert.equal(errorMessage(new TypeError("internal"), "Failed"), "Failed");
    assert.equal(errorMessage(new Error("Room not found."), "Failed"), "Room not found.");
  } finally { console.error = log; }
});

test("only admins can grant access, and only to existing accounts", async () => {
  globalThis.__auth = {
    getUserByEmail: async (email) => {
      if (email === "new@example.test") return { uid: "new-uid" };
      throw Object.assign(new Error("missing"), { code: "auth/user-not-found" });
    },
  };
  const request = { email: " New@Example.test ", full_name: "New Person", role: "sse" };
  for (const role of ["sse", "coordinator", null]) {
    as(role);
    fails(await A.grantUserAccess(request), role ? /Forbidden/ : /Unauthorized/);
  }
  as("admin");
  fails(await A.grantUserAccess({ ...request, email: "ghost@example.test" }), /No sign-in account/);
  fails(await A.grantUserAccess({ ...request, role: "owner" }), /valid role/);
  fails(await A.grantUserAccess({ ...request, email: "bad" }), /valid email/);
  ok(await A.grantUserAccess(request));
  assert.equal(get("profiles", "new-uid").role, "sse");
  assert.equal(get("profiles", "new-uid").is_active, true);
  fails(await A.grantUserAccess(request), /already has a profile/);
});

test("only Admins can see the server's health or start a backup", async () => {
  const SV = await load("actions/server");
  for (const role of ["coordinator", "sse"]) {
    as(role);
    fails(await SV.getServerHealth(), /Only Admins/);
    fails(await SV.runBackupNow(), /Only Admins/);
  }
  globalThis.__actor = null;
  fails(await SV.getServerHealth(), /log in/);
});

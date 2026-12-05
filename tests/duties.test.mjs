import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, get, load, ok, prop, reset } from "./helpers/fake-app.mjs";

const S = await load("actions/schedules");
const A = await load("actions/admin");
const P = await load("actions/profiles");
const W = await load("lib/permissions");

const FUTURE = "2099-03-03"; // a Tuesday
const sse = (...duties) => {
  const actor = as("sse");
  actor.profile = { full_name: "Sample SSE", sse_duties: duties };
};
const newClass = () => S.createClassSchedule({ room_id: "r2", course_code: "DC", course_title: "New", lecturer_name: "N", batch: "B", day_of_week: "Friday", start_time: "09:00", end_time: "11:00" });
const request = () => get("activity_proposals", "p1");

beforeEach(() => {
  reset();
  col("activity_proposals").set("p1", prop({ coordinator_id: "u-coordinator", activity_date: FUTURE }));
});

test("an SSE without duties cannot change anything", async () => {
  sse();
  fails(await A.reviewActivityProposal("p1", "approved"), /Forbidden/);
  fails(await newClass(), /Forbidden/);
  fails(await A.cancelClassSchedule("c1"), /Forbidden/);
  fails(await A.skipClassDate("c1", "2099-03-02"), /Forbidden/);
});

test("each duty allows only its own work", async () => {
  sse("club");
  fails(await newClass(), /Forbidden/);
  fails(await A.cancelClassSchedule("c1"), /Forbidden/);
  ok(await A.reviewActivityProposal("p1", "approved"));
  assert.equal(request().status, "approved");

  sse("class");
  fails(await A.reviewActivityProposal("p1", "rejected", "no"), /Forbidden/);
  ok(await newClass());
  ok(await A.skipClassDate("c1", "2099-03-02"));
  ok(await A.restoreClassDate("c1", "2099-03-02"));
  ok(await A.cancelClassSchedule("c1"));
  fails(await A.deleteClassSchedule("c1"), /Forbidden/);
});

test("duties mean nothing on another role", () => {
  assert.equal(W.canReviewRequests({ role: "coordinator", sse_duties: ["club"] }), false);
  assert.equal(W.canEditTimetable({ role: "coordinator", sse_duties: ["class"] }), false);
  assert.equal(W.canReviewRequests({ role: "admin" }), true);
  assert.equal(W.homePath({ role: "sse", sse_duties: ["class"] }), "/timetable");
});

test("only an Admin sets duties, and only on an SSE", async () => {
  col("profiles").set("s1", { role: "sse", is_active: true });
  col("profiles").set("c9", { role: "coordinator", is_active: true });
  sse("club", "class");
  fails(await P.adminSetSseDuties("s1", ["club"]), /Forbidden/);
  as("coordinator");
  fails(await P.adminSetSseDuties("s1", ["club"]), /Forbidden/);
  as("admin");
  fails(await P.adminSetSseDuties("s1", ["admin"]), /valid SSE duties/);
  fails(await P.adminSetSseDuties("c9", ["club"]), /Only SSE accounts/);
  ok(await P.adminSetSseDuties("s1", ["class", "club", "club"]));
  assert.deepEqual(get("profiles", "s1").sse_duties, ["club", "class"]);
  fails(await P.adminUpdateUserRole("s1", "coordinator"), /club first/);
  ok(await P.adminSetClubName("s1", "Drama Club"));
  ok(await P.adminUpdateUserRole("s1", "coordinator"));
  assert.deepEqual(get("profiles", "s1").sse_duties, []);
});

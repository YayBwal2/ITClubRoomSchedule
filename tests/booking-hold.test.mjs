import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, get, load, ok, prop, reset } from "./helpers/fake-app.mjs";

const B = await load("actions/bookings");
const A = await load("actions/admin");

const HELD = /already been requested/;
const details = (o = {}) => ({ title: "Probe", club_name: "Club", description: "probe", expected_attendees: 5, room_id: "r1", activity_date: "2099-03-02", start_time: "09:00", end_time: "11:00", ...o });
const submit = (o) => B.createActivityProposal(details(o));
const available = async (o = {}) =>
  (await B.checkRoomAvailability({ room_id: "r1", activity_date: "2099-03-02", start_time: "09:00", end_time: "11:00", ...o })).data;
const sse = () => {
  as("sse").profile = { full_name: "Club SSE", sse_duties: ["club"] };
};

// reset(): "p1" waits for room r1, 09:00-11:00; class "c1" uses it 13:00-14:00.
beforeEach(() => {
  reset();
  col("activity_proposals").set("p1", prop({ coordinator_id: "someone" }));
  as("coordinator");
});

test("a requested slot cannot be requested again", async () => {
  fails(await submit(), HELD);
  fails(await submit({ start_time: "10:30", end_time: "12:00" }), HELD);
  ok(await submit({ start_time: "11:00", end_time: "12:00" }));
  ok(await submit({ room_id: "r2" }));
});

test("rejecting or cancelling frees the slot", async () => {
  sse();
  ok(await A.reviewActivityProposal("p1", "rejected", "Not this time"));
  as("coordinator");
  ok(await submit());
});

test("the club SSE's approval confirms the request", async () => {
  sse();
  ok(await A.reviewActivityProposal("p1", "approved"));
  assert.equal(get("activity_proposals", "p1").status, "approved");
});

test("older requests for the same slot: the first approval wins", async () => {
  col("activity_proposals").set("p2", prop({ coordinator_id: "u-coordinator" }));
  // Details can still be edited while the slot stays the same.
  ok(await B.updateActivityProposal("p2", details({ title: "New title" })));
  sse();
  ok(await A.reviewActivityProposal("p1", "approved"));
  fails(await A.reviewActivityProposal("p2", "approved"), /already booked/);
});

test("moving a request onto a held slot is refused", async () => {
  col("activity_proposals").set("p2", prop({ coordinator_id: "u-coordinator", room_id: "r2", room_name: "Room 2" }));
  fails(await B.updateActivityProposal("p2", details()), HELD);
});

test("a coordinator learns only that a room is busy", async () => {
  const requested = await available();
  assert.equal(requested.is_available, false);
  assert.deepEqual(requested.pending_slots.map((s) => [s.title, s.subtitle]), [["Requested", ""]]);

  const taught = await available({ start_time: "13:00", end_time: "14:00" });
  assert.doesNotMatch(taught.conflict_reason, /OOP|B1/);
  assert.deepEqual(taught.busy_slots.map((s) => [s.title, s.subtitle]), [["Unavailable", ""]]);
  const refused = await submit({ start_time: "13:00", end_time: "14:00" });
  fails(refused, /unavailable/);
  assert.doesNotMatch(refused.error, /OOP|B1/);

  sse();
  assert.match((await available({ start_time: "13:00", end_time: "14:00" })).conflict_reason, /OOP/);
});

test("other rooms offered are free of requests too", async () => {
  col("activity_proposals").set("p2", prop({ room_id: "r2", room_name: "Room 2" }));
  const result = await available();
  assert.deepEqual(result.alternative_rooms, []);
});

test("a request does not block itself", async () => {
  col("activity_proposals").set("p1", prop({ coordinator_id: "u-coordinator" }));
  assert.equal((await available({ exclude_proposal_id: "p1" })).is_available, true);
});

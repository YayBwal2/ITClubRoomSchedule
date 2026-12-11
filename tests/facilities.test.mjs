import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, fails, get, load, ok, reset, room } from "./helpers/fake-app.mjs";

const R = await load("actions/rooms");
const F = await load("lib/facilities");

beforeEach(() => {
  reset();
  as("admin");
});

test("an Admin can add, change and clear a room's own facilities", async () => {
  ok(await R.updateRoom("r1", { other_facilities: ["  Sound   system ", "Smart TV", "smart tv", "", "projector"] }));
  // Tidied: no blanks, repeats, or a second "Projector".
  assert.deepEqual(get("rooms", "r1").other_facilities, ["Sound system", "Smart TV"]);
  assert.deepEqual(F.facilityNames(get("rooms", "r1")), ["Projector", "Air conditioning", "Whiteboard", "Sound system", "Smart TV"]);
  // Changing something else leaves them alone.
  ok(await R.updateRoom("r1", { capacity: 41 }));
  assert.deepEqual(get("rooms", "r1").other_facilities, ["Sound system", "Smart TV"]);
  ok(await R.updateRoom("r1", { other_facilities: [] }));
  assert.deepEqual(get("rooms", "r1").other_facilities, []);

  const made = await R.createRoom(room({ name: "Lab", other_facilities: ["Computers", "ကွန်ပျူတာ"] }));
  ok(made);
  assert.deepEqual(made.data.other_facilities, ["Computers", "ကွန်ပျူတာ"]);
});

test("rooms saved before this still work without the new field", async () => {
  assert.deepEqual(F.facilityNames(get("rooms", "r1")), ["Projector", "Air conditioning", "Whiteboard"]);
  ok(await R.createRoom(room({ name: "Plain" })));
});

test("bad facility lists are refused, and only Admins may change them", async () => {
  fails(await R.updateRoom("r1", { other_facilities: "Speakers" }), /list of names/);
  fails(await R.updateRoom("r1", { other_facilities: [3] }), /list of names/);
  fails(await R.updateRoom("r1", { other_facilities: ["x".repeat(41)] }), /40 characters/);
  fails(await R.updateRoom("r1", { other_facilities: Array.from({ length: 21 }, (_, i) => "F" + i) }), /up to 20/);
  for (const role of ["sse", "coordinator"]) {
    as(role);
    fails(await R.updateRoom("r1", { other_facilities: ["Speakers"] }), /Only Admins/);
  }
});

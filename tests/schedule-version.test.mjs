import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, load, ok, reset } from "./helpers/fake-app.mjs";

const A = await load("actions/admin");
const B = await load("actions/bookings");

beforeEach(() => {
  reset();
  col("audit_logs").set("old-log", { collection: "rooms", action: "update", created_at: "2026-01-01T00:00:00.000Z" });
});

test("the Room schedule's change marker moves when something is saved", async () => {
  as("sse");
  const before = await B.getScheduleVersion();
  ok(before);
  assert.equal(before.data, "old-log");

  as("admin");
  ok(await A.reviewActivityProposal("p1", "approved"));
  as("sse");
  const after = await B.getScheduleVersion();
  ok(after);
  assert.notEqual(after.data, "old-log");
  assert.equal(col("audit_logs").get(after.data).collection, "activity_proposals");
});

test("signed-out visitors cannot read the change marker", async () => {
  globalThis.__actor = null;
  fails(await B.getScheduleVersion(), /./);
});

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, load, reset } from "./helpers/fake-app.mjs";

const serverA = await load("lib/rate-limit", "a");
const serverB = await load("lib/rate-limit", "b");
const proxy = await load("proxy");

beforeEach(reset);

const hit = (server, key, now) => server.isRateLimited(globalThis.__db, key, 3, 60_000, now);

test("two servers share one rate limit", async () => {
  const now = 1_000_000;
  assert.equal(await hit(serverA, "user", now), false);
  assert.equal(await hit(serverA, "user", now), false);
  assert.equal(await hit(serverB, "user", now), false);
  assert.equal(await hit(serverB, "user", now), true, "fourth request overall");
  assert.equal(await hit(serverB, "someone-else", now), false);
  assert.equal(col("rate_limits").size, 2);
  assert.equal(await hit(serverA, "user", now + 60_000), false, "a new window");
});

test("a database failure falls back to the per-server limit", async () => {
  const broken = { collection: () => ({ doc: () => ({}) }), runTransaction: async () => { throw new Error("offline"); } };
  const log = console.error; console.error = () => {};
  try {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await serverA.isRateLimited(broken, "offline-user", 3, 60_000, 5));
    assert.deepEqual(results, [false, false, false, true]);
  } finally { console.error = log; }
});

test("only scripts carrying the request's nonce may run", async () => {
  const { NextRequest } = await import("next/server.js");
  const policyFor = () => proxy.proxy(new NextRequest("http://localhost/rooms")).headers.get("content-security-policy");
  const [first, second] = [policyFor(), policyFor()];
  const scripts = first.split("; ").find((d) => d.startsWith("script-src"));
  assert.match(scripts, /^script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'$/);
  assert.notEqual(first, second, "a fresh nonce each time");
  assert.match(proxy.buildContentSecurityPolicy("n", true), /'unsafe-eval'/);
  assert.doesNotMatch(proxy.buildContentSecurityPolicy("n", false), /unsafe-eval|script-src[^;]*unsafe-inline/);
});

test("a day's schedule holds only that day, limited by role", async () => {
  const B = await load("actions/bookings");
  const base = col("activity_proposals").get("p1");
  col("activity_proposals").set("other-day", { ...base, activity_date: "2099-03-03", status: "approved" });
  col("activity_proposals").set("approved", { ...base, status: "approved", coordinator_id: "x", organizer_phone: "1" });
  col("activity_proposals").set("their-pending", { ...base, coordinator_id: "x" });
  col("activity_proposals").set("my-pending", { ...base, coordinator_id: "u-coordinator" });
  col("activity_proposals").set("rejected", { ...base, status: "rejected" });
  const weekly = col("class_schedules").get("c1");
  col("class_schedules").set("tuesday", { ...weekly, day_of_week: "Tuesday" });
  col("class_schedules").set("cancelled", { ...weekly, status: "cancelled" });
  col("class_schedules").set("later-date", { ...weekly, date: "2099-03-09" });

  as("coordinator");
  const mine = (await B.getDaySchedule("2099-03-02")).data;
  assert.deepEqual(mine.proposals.map((p) => p.id).sort(), ["approved", "my-pending", "p1", "their-pending"]);
  const seen = (id) => mine.proposals.find((p) => p.id === id);
  assert.equal(seen("approved").organizer_phone, undefined);
  assert.deepEqual([seen("approved").title, seen("approved").club_name], ["Unavailable", ""]);
  assert.deepEqual([seen("their-pending").title, seen("their-pending").coordinator_id], ["Requested", ""]);
  assert.equal(seen("my-pending").coordinator_id, "u-coordinator");
  assert.deepEqual(mine.classes.map((c) => c.id), ["c1"]);
  assert.deepEqual(
    [mine.classes[0].course_title, mine.classes[0].lecturer_name, mine.classes[0].batch],
    ["Unavailable", "", ""]
  );

  as("sse");
  const staff = (await B.getDaySchedule("2099-03-02")).data;
  assert.deepEqual(staff.proposals.map((p) => p.id).sort(), ["approved", "my-pending", "p1", "their-pending"]);

  assert.match((await B.getDaySchedule("tomorrow")).error, /valid date/);
  as(null);
  assert.match((await B.getDaySchedule("2099-03-02")).error, /Unauthorized/);
});

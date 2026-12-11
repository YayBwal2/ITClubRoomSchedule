import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./helpers/fake-app.mjs";

const { summarizeVisits, LIMITS } = await load("lib/visit-log");
const NOW = Date.parse("2026-12-11T06:00:00Z");
const line = (secondsAgo, ip, uri, status = 200, duration = 0.02) =>
  JSON.stringify({ ts: (NOW - secondsAgo * 1000) / 1000, request: { client_ip: ip, remote_ip: ip, uri, method: "GET", host: "rooms.example" }, status, duration });

test("counts visits for the last hour and day, and ignores older ones", () => {
  const lines = [line(60, "1.1.1.1", "/login"), line(7200, "2.2.2.2", "/schedule?date=2026-12-11"), line(90000, "3.3.3.3", "/old"), "not json", ""];
  const s = summarizeVisits(lines, NOW);
  assert.equal(s.lastHour, 1);
  assert.equal(s.lastDay, 2);
  assert.equal(s.visitors, 2);
  assert.deepEqual(s.topPages.map((p) => p.path).sort(), ["/login", "/schedule"], "query strings are dropped");
  assert.deepEqual(s.warnings, []);
});

test("warns about floods, one heavy visitor, scanners and server errors", () => {
  const lines = [];
  for (let i = 0; i < LIMITS.floodPerMinute; i++) lines.push(line(30, "9.9.9.9", "/schedule"));
  for (let i = 0; i < LIMITS.oneVisitorMinimum - LIMITS.floodPerMinute; i++) lines.push(line(3000 + i * 61, "9.9.9.9", "/schedule"));
  for (let i = 0; i < LIMITS.scanningNotFound; i++) lines.push(line(600 + i, "8.8.8.8", `/wp-admin/${i}.php`, 404));
  for (let i = 0; i < LIMITS.serverErrors; i++) lines.push(line(900, "7.7.7.7", "/bookings", 502));
  lines.push(line(1200, "6.6.6.6", "/_next/static/chunks/app.js"));
  const s = summarizeVisits(lines, NOW);
  assert.equal(s.busiestMinute.requests, LIMITS.floodPerMinute);
  assert.equal(s.statuses.serverError, LIMITS.serverErrors);
  assert.equal(s.topVisitors[0].ip, "9.9.9.9");
  const text = s.warnings.join("\n");
  assert.match(text, /Possible flood/);
  assert.match(text, /9\.9\.9\.9\) made \d+% of all requests/);
  assert.match(text, /8\.8\.8\.8 asked for 100 pages that do not exist/);
  assert.match(text, /20 requests failed with a server error/);
});

test("the app's own files count as one page", () => {
  const s = summarizeVisits([line(5, "1.1.1.1", "/_next/static/a.js"), line(6, "1.1.1.1", "/_next/static/b.css"), line(7, "1.1.1.1", "/login")], NOW);
  assert.deepEqual(s.topPages, [{ path: "/_next/… (app files)", requests: 2 }, { path: "/login", requests: 1 }]);
});

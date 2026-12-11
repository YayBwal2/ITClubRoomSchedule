import { test } from "node:test";
import assert from "node:assert/strict";
import { Timestamp } from "firebase-admin/firestore";
import { fromPlain, oldBackups, sameData, toPlain } from "../scripts/backup-lib.mjs";

test("backups keep timestamps, nested data and lists as they were", () => {
  const data = { name: "Room 1", floor: 2, ok: true, none: null, tags: ["a", { b: 1 }],
    expires_at: Timestamp.fromDate(new Date("2026-12-11T02:00:00.000Z")), nested: { when: Timestamp.fromMillis(0) } };
  const json = JSON.parse(JSON.stringify(toPlain(data)));
  assert.deepEqual(json.expires_at, { __timestamp: "2026-12-11T02:00:00.000Z" });
  const back = fromPlain(json);
  assert.ok(back.expires_at instanceof Timestamp);
  assert.equal(back.expires_at.toMillis(), data.expires_at.toMillis());
  assert.ok(sameData(back, data));
  assert.ok(!sameData({ ...back, floor: 3 }, data));
  assert.ok(sameData({ b: 1, a: 2 }, { a: 2, b: 1 }), "key order does not matter");
});

test("only our oldest backup files are removed", () => {
  const names = ["backup.log", "cfss-2026-12-09_0200.json.gz", "cfss-2026-12-11_0200.json.gz", "cfss-2026-12-10_0200.json.gz", "notes.txt"];
  assert.deepEqual(oldBackups(names, 2), ["cfss-2026-12-09_0200.json.gz"]);
  assert.deepEqual(oldBackups(names, 30), []);
});

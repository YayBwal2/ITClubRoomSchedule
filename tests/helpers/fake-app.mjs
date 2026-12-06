/**
 * Test support: loads the real TypeScript Server Actions against an in-memory
 * stand-in for Firestore and a faked signed-in user. It does not exercise real
 * Firebase, composite indexes, concurrency or the security rules.
 */
import { registerHooks, createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import fs from "node:fs";
import assert from "node:assert/strict";

const ROOT = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const require = createRequire(ROOT + "/package.json");
const ts = require("typescript");
// Resolve before the hooks are registered, or resolving would recurse.
const PACKAGES = Object.fromEntries(
  ["next/server", "firebase-admin/firestore"].map((name) => [
    name,
    pathToFileURL(require.resolve(name)).href,
  ])
);

// ---- in-memory Firestore (equality filters, orderBy, buffered transactions)
export let store = {};
let auto = 0;
const clone = (v) => structuredClone(v);
const noUndef = (v, p="") => { if (v === undefined) throw new Error("undefined value at "+p);
  if (v && typeof v === "object") for (const [k,x] of Object.entries(v)) noUndef(x, p+"."+k); };
export const col = (name) => (store[name] ??= new Map());
const snapOf = (ref) => { const d = col(ref.c).get(ref.id); return { id: ref.id, ref, exists: !!d, data: () => d && clone(d) }; };
const makeRef = (c, id) => ({ c, id, get: async function () { return snapOf(this); },
  delete: async function () { col(this.c).delete(this.id); } });
const makeQuery = (c, filters = [], order = null, max = Infinity) => ({
  doc: (id) => { if (id !== undefined && (!id || id.includes("/"))) throw new Error("bad doc path"); return makeRef(c, id ?? "auto" + ++auto); },
  where: (f, op, v) => { assert.equal(op, "=="); assert.notEqual(v, undefined); return makeQuery(c, [...filters, [f, v]], order, max); },
  orderBy: (f, dir = "asc") => makeQuery(c, filters, [f, dir], max),
  limit: (n) => makeQuery(c, filters, order, n),
  get: async () => { let docs = [...col(c).keys()].map((id) => snapOf(makeRef(c, id)))
      .filter((s) => filters.every(([f, v]) => s.data()[f] === v));
    if (order) docs.sort((a, b) => { const x = a.data()[order[0]], y = b.data()[order[0]]; return (x < y ? -1 : x > y ? 1 : 0) * (order[1] === "desc" ? -1 : 1); });
    return { docs: docs.slice(0, max) }; },
});
const db = {
  collection: (c) => makeQuery(c),
  batch: () => {
    const writes = [];
    return {
      update: (r, d) => { noUndef(d); writes.push(() => { assert(col(r.c).has(r.id)); col(r.c).set(r.id, { ...col(r.c).get(r.id), ...clone(d) }); }); },
      commit: async () => { writes.forEach((w) => w()); },
    };
  },
  runTransaction: async (fn) => {
    const writes = [];
    const tx = {
      get: async (t) => { assert.equal(writes.length, 0, "read after write in transaction"); return t.get(); },
      set: (r, d) => { noUndef(d); writes.push(() => col(r.c).set(r.id, clone(d))); },
      update: (r, d) => { noUndef(d); writes.push(() => { assert(col(r.c).has(r.id)); const next = { ...col(r.c).get(r.id) };
        for (const [k, v] of Object.entries(d)) { if (v?.constructor?.name === "DeleteTransform") delete next[k]; else next[k] = clone(v); }
        col(r.c).set(r.id, next); }); },
      delete: (r) => writes.push(() => col(r.c).delete(r.id)),
    };
    const out = await fn(tx); writes.forEach((w) => w()); return out;
  },
};
globalThis.__db = db;
globalThis.__actor = null;

globalThis.__db = db;
globalThis.__actor = null;
globalThis.__auth = null;
/** Cookies the fake `next/headers` returns. */
globalThis.__cookies = new Map();

const STUBS = {
  "stub:admin": `export const getAuthenticatedActor = async () => globalThis.__actor;
export const getFirebaseAdmin = () => ({ db: globalThis.__db, auth: globalThis.__auth });
export const isFirebaseAdminConfigured = () => true;`,
  "stub:headers": `export const cookies = async () => ({ get: (name) => globalThis.__cookies.has(name) ? { value: globalThis.__cookies.get(name) } : undefined });
export const headers = async () => ({ get: (name) => globalThis.__headers?.[name.toLowerCase()] ?? null });`,
};

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/lib/firebase/admin") return { url: "stub:admin", shortCircuit: true };
    if (spec === "next/headers") return { url: "stub:headers", shortCircuit: true };
    if (PACKAGES[spec]) return { url: PACKAGES[spec], shortCircuit: true };
    if (spec.startsWith("@/")) return { url: pathToFileURL(`${ROOT}/src/${spec.slice(2)}.ts`).href, shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (STUBS[url]) return { format: "module", source: STUBS[url], shortCircuit: true };
    if (url.startsWith("file:") && new URL(url).pathname.endsWith(".ts")) {
      const source = ts.transpileModule(fs.readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: 99, target: 99, isolatedModules: true } }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return next(url, ctx);
  },
});

/**
 * Import a source file, e.g. load("actions/admin"). A distinct `instance` gives
 * a separate copy with its own memory, like another server.
 */
export const load = (path, instance = "") =>
  import(pathToFileURL(`${ROOT}/src/${path}.ts`).href + (instance && `?${instance}`));

export const clearStore = () => { store = {}; globalThis.__cookies.clear(); };
export const get = (c, id) => col(c).get(id);
export const as = (role, uid = "u-" + role) =>
  (globalThis.__actor = role && {
    uid, email: "x", role,
    // Every coordinator account belongs to one club.
    profile: { full_name: "Tester", ...(role === "coordinator" ? { club_name: "Test Club" } : {}) },
  });
export const ok = (res) => assert.equal(res.error, null);
export const fails = (res, re) => {
  assert.equal(res.success ?? res.data !== null, false, "expected failure");
  assert.match(res.error, re);
};

/** A Monday far in the future. */
export const FUT = "2099-03-02";
export const room = (o = {}) => ({ name: "Room 1", campus: "C1", building: "B", floor: 1, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active", ...o });
const hm = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
const timed = (o) => ({ ...(o.start_minutes !== undefined && !o.start_time ? { start_time: hm(o.start_minutes) } : {}), ...(o.end_minutes !== undefined && !o.end_time ? { end_time: hm(o.end_minutes) } : {}) });
export const prop = (o = {}) => ({ status: "pending", room_id: "r1", room_name: "Room 1", campus: "C1", activity_date: FUT, start_time: "09:00", end_time: "11:00", start_minutes: 540, end_minutes: 660, expected_attendees: 10, title: "T", club_name: "Club", created_at: "2099-01-01", ...o, ...timed(o) });
export const cls = (o = {}) => ({ status: "active", room_id: "r1", room_name: "Room 1", campus: "C1", day_of_week: "Monday", start_time: "13:00", end_time: "14:00", start_minutes: 780, end_minutes: 840, course_code: "DC", course_title: "OOP", batch: "B1", lecturer_name: "L", ...o, ...timed(o) });
/** Two rooms, one pending proposal (p1) and one weekly class (c1). */
export const reset = () => { clearStore(); col("rooms").set("r1", room()); col("rooms").set("r2", room({ name: "Room 2" }));
  col("activity_proposals").set("p1", prop()); col("class_schedules").set("c1", cls()); };

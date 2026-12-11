import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { as, clearStore, col, load } from "./helpers/fake-app.mjs";

// This file tests the real sign-in check, so only the layers under it are faked.
const STUBS = {
  "stub:fb-app": `export const getApps = () => [{}]; export const getApp = () => ({});
export const initializeApp = () => ({}); export const cert = () => ({});`,
  "stub:fb-auth": `export const getAuth = () => globalThis.__auth;`,
  "stub:fb-store": `export const getFirestore = () => globalThis.__store;`,
  "stub:request": `export const headers = async () => new Headers();
export const cookies = async () => ({ get: (name) => globalThis.__cookies.has(name) ? { value: globalThis.__cookies.get(name) } : undefined });`,
};
const REPLACED = {
  "firebase-admin/app": "stub:fb-app",
  "firebase-admin/auth": "stub:fb-auth",
  "firebase-admin/firestore": "stub:fb-store",
  "next/headers": "stub:request",
};
registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith("/lib/firebase/admin.ts?real") && REPLACED[spec]) {
      return { url: REPLACED[spec], shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (STUBS[url]) return { format: "module", source: STUBS[url], shortCircuit: true };
    return next(url, ctx);
  },
});

process.env.FIREBASE_PROJECT_ID = "test-project";
process.env.FIREBASE_CLIENT_EMAIL = "test@example.invalid";
process.env.FIREBASE_PRIVATE_KEY = "not-a-real-key";

const real = await load("lib/firebase/admin", "real");
const B = await load("actions/bookings");
const A = await load("actions/admin");

let steps = [];
let revoked = false;
let profileError = null;
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
  clearStore();
  steps = [];
  revoked = false;
  profileError = null;
  col("profiles").set("u1", { role: "sse", is_active: true, email: "a@b.c" });
  globalThis.__auth = {
    verifySessionCookie: async (cookie, checkRevoked) => {
      if (cookie === "forged") throw new Error("bad signature");
      if (!checkRevoked) return { uid: cookie };
      steps.push("revocation start");
      await pause();
      steps.push("revocation end");
      if (revoked) throw new Error("revoked");
      return { uid: cookie };
    },
  };
  globalThis.__store = {
    collection: (name) => ({
      doc: (id) => ({
        get: async () => {
          steps.push("profile start");
          if (profileError) throw profileError;
          const data = col(name).get(id);
          return { id, exists: Boolean(data), data: () => data };
        },
      }),
    }),
  };
});

const signedInAs = async (cookie) => {
  if (cookie) globalThis.__cookies.set("cfss_session", cookie);
  return real.getAuthenticatedActor();
};

test("revocation and profile lookups run side by side", async () => {
  assert.equal((await signedInAs("u1")).role, "sse");
  assert.deepEqual(steps, ["revocation start", "profile start", "revocation end"]);
});

test("a revoked, forged, missing or switched-off sign-in gets nothing", async () => {
  assert.equal(await signedInAs(null), null);
  assert.equal(await signedInAs("forged"), null);
  assert.deepEqual(steps, [], "nothing is read for a forged cookie");
  assert.equal(await signedInAs("stranger"), null);
  col("profiles").set("u1", { role: "sse", is_active: false });
  assert.equal(await signedInAs("u1"), null);
  col("profiles").set("u1", { role: "sse", is_active: true });
  revoked = true;
  assert.equal(await signedInAs("u1"), null);
});

test("a database failure is reported, not treated as signed out", async () => {
  profileError = new Error("unavailable");
  await assert.rejects(signedInAs("u1"), /unavailable/);
});

test("the combined screen requests keep the same permissions", async () => {
  as(null);
  assert.match((await B.getScheduleBoard("2099-03-02")).error, /Unauthorized/);
  assert.match((await A.getOverview("2099-03-02")).error, /Unauthorized/);
  as("coordinator");
  assert.deepEqual((await B.getScheduleBoard("2099-03-02")).data, {
    rooms: [],
    day: { classes: [], proposals: [] },
  });
  assert.match((await A.getOverview("2099-03-02")).error, /Forbidden/);
  as("sse");
  assert.deepEqual((await A.getOverview("2099-03-02")).data, {
    sessions: [],
    pending: [],
  });
});

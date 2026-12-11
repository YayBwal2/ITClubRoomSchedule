import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, clearStore, col, load } from "./helpers/fake-app.mjs";

const route = await load("app/api/auth/session/route");
const P = await load("actions/profiles");

let minted = 0;
let revoked = [];
const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  clearStore();
  minted = 0;
  revoked = [];
  col("profiles").set("good", { role: "coordinator", is_active: true });
  col("profiles").set("off", { role: "coordinator", is_active: false });
  globalThis.__auth = {
    verifyIdToken: async (token) => {
      if (token === "bad") throw new Error("invalid token");
      const stale = token === "stale";
      const uid = stale ? "good" : token;
      return { uid, auth_time: now() - (stale ? 3600 : 5) };
    },
    createSessionCookie: async () => (minted++, "cookie-value"),
    verifySessionCookie: async () => ({ uid: "good" }),
    revokeRefreshTokens: async (uid) => revoked.push(uid),
  };
});

const request = (method, idToken, origin = "http://localhost") =>
  new Request("http://localhost/api/auth/session", {
    method,
    headers: { host: "localhost", ...(origin ? { origin } : {}) },
    ...(idToken ? { body: JSON.stringify({ idToken }) } : {}),
  });

test("sign-in requires an active profile and a recent password entry", async () => {
  const log = console.error; console.error = () => {};
  try {
    for (const [token, status] of [["stranger", 403], ["off", 403], ["bad", 401], ["stale", 401], ["good", 200]]) {
      const before = minted;
      const res = await route.POST(request("POST", token));
      assert.equal(res.status, status, token);
      assert.equal(Boolean(res.headers.get("set-cookie")), status === 200, token);
      assert.equal(minted - before, status === 200 ? 1 : 0, token);
    }
  } finally { console.error = log; }
  assert.deepEqual([...col("profiles").keys()], ["good", "off"]);
});

test("other sites cannot sign a browser in or out", async () => {
  for (const origin of ["https://evil.example", null]) {
    assert.equal((await route.POST(request("POST", "good", origin))).status, 403);
    assert.equal((await route.DELETE(request("DELETE", null, origin))).status, 403);
  }
  assert.equal(minted, 0);
});

test("sign-out revokes the session and clears the cookie", async () => {
  globalThis.__cookies.set("cfss_session", "cookie-value");
  const res = await route.DELETE(request("DELETE"));
  assert.equal(res.status, 200);
  assert.deepEqual(revoked, ["good"]);
  assert.match(res.headers.get("set-cookie"), /cfss_session=;/);
});

test("a removed profile is not recreated by editing it", async () => {
  as("coordinator", "gone");
  const res = await P.updateOwnProfile({ full_name: "Gone" });
  assert.equal(res.success, false);
  assert.equal(col("profiles").has("gone"), false);
});

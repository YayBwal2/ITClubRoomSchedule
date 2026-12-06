import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, get, load, ok, reset } from "./helpers/fake-app.mjs";

const PW = await load("actions/passwords");
const P = await load("actions/profiles");
const B = await load("actions/bookings");
const A = await load("actions/admin");

/** A stand-in for Firebase Authentication. */
let accounts, passwords, revoked;
let address = 0;
let person, email;
beforeEach(() => {
  reset();
  accounts = new Map([[email, person], ["off@school.test", "u-off"], ["noprofile@school.test", "u-none"]]);
  passwords = new Map();
  revoked = [];
  globalThis.__auth = {
    getUserByEmail: async (email) => {
      if (!accounts.has(email)) throw Object.assign(new Error("none"), { code: "auth/user-not-found" });
      return { uid: accounts.get(email) };
    },
    updateUser: async (uid, { password }) => {
      if (password.length < 6) throw Object.assign(new Error("weak"), { code: "auth/invalid-password" });
      passwords.set(uid, password);
    },
    revokeRefreshTokens: async (uid) => revoked.push(uid),
    createUser: async ({ email }) => {
      const uid = "new-" + email;
      accounts.set(email, uid);
      return { uid };
    },
    deleteUser: async () => {},
  };
  // Each test comes from its own address, so the per-address limit does not carry over.
  globalThis.__headers = { "x-real-ip": `10.0.0.${++address}` };
  // A fresh person per test: the in-memory rate limit outlives a test.
  person = `p${address}`;
  email = `${person}@school.test`;
  accounts.set(email, person);
  col("profiles").set(person, { id: person, email, full_name: "Aye", role: "coordinator", club_name: "Chess Club", is_active: true });
  col("profiles").set("u-off", { id: "u-off", email: "off@school.test", full_name: "Off", role: "sse", is_active: false });
  globalThis.__actor = null;
});

const SENT = /If this account exists/;
const requests = () => [...col("password_resets").keys()];

test("asking for a new password gives the same answer whether or not the account exists", async () => {
  for (const who of [email, "nobody@school.test", "off@school.test", "noprofile@school.test"]) {
    const res = await PW.requestPasswordReset(who);
    ok(res);
    assert.match(res.message, SENT);
  }
  // Only the real, active account with access is listed.
  assert.deepEqual(requests(), [person]);
  const saved = get("password_resets", person);
  assert.equal(saved.full_name, "Aye");
  assert.equal(saved.club_name, "Chess Club");
  assert.equal(saved.times, 1);
});

test("asking again adds to one request, and floods are cut off", async () => {
  ok(await PW.requestPasswordReset(email.toUpperCase() + " "));
  ok(await PW.requestPasswordReset(email));
  assert.equal(get("password_resets", person).times, 2);
  ok(await PW.requestPasswordReset(email));
  // The fourth within the hour is dropped quietly, with the same answer.
  const fourth = await PW.requestPasswordReset(email);
  assert.match(fourth.message, SENT);
  assert.equal(get("password_resets", person).times, 3);
  // One address may ask five times in ten minutes.
  ok(await PW.requestPasswordReset("a@school.test"));
  fails(await PW.requestPasswordReset("b@school.test"), /Too many requests/);
  fails(await PW.requestPasswordReset(""), /Enter your email/);
});

test("only Admins see requests and set temporary passwords", async () => {
  ok(await PW.requestPasswordReset(email));
  for (const role of ["coordinator", "sse"]) {
    as(role);
    fails(await PW.getPasswordResetRequests(), /Only Admins/);
    fails(await PW.adminSetTemporaryPassword(person, "temp-pass-1"), /Only Admins/);
    fails(await PW.adminDismissPasswordReset(person), /Only Admins/);
  }
  as("admin");
  const list = await PW.getPasswordResetRequests();
  ok(list);
  assert.deepEqual(list.data.map((r) => r.id), [person]);
});

test("a temporary password signs the account out and must be replaced at the next sign-in", async () => {
  ok(await PW.requestPasswordReset(email));
  as("admin");
  fails(await PW.adminSetTemporaryPassword(person, "short"), /8 to 128/);
  fails(await PW.adminSetTemporaryPassword("u-admin", "temp-pass-1"), /your own password/);
  fails(await PW.adminSetTemporaryPassword("u-ghost", "temp-pass-1"), /not found/);
  ok(await PW.adminSetTemporaryPassword(person, "temp-pass-1"));
  assert.equal(passwords.get(person), "temp-pass-1");
  assert.deepEqual(revoked, [person]);
  assert.equal(get("profiles", person).must_change_password, true);
  assert.deepEqual(requests(), [], "the request is done");
  const log = [...col("audit_logs").values()].find((l) => l.document_id === person);
  assert.ok(log);
  assert.doesNotMatch(JSON.stringify(log), /temp-pass-1/, "the password is never logged");

  // Signed in with it: only the profile and the new-password step work.
  as("coordinator", person).profile = { ...get("profiles", person) };
  const me = await P.getCurrentProfile();
  ok(me);
  assert.equal(me.data.must_change_password, true);
  fails(await B.getMyActivityProposals(), /choose a new password first/);
  fails(await PW.setNewPassword("1234567"), /8 to 128/);
  ok(await PW.setNewPassword("my-own-password"));
  assert.equal(passwords.get(person), "my-own-password");
  assert.equal(get("profiles", person).must_change_password, undefined);
  assert.deepEqual(revoked, [person, person]);

  // After that, the Profile page (with the current password) is the way to change it.
  as("coordinator", person).profile = { ...get("profiles", person) };
  ok(await B.getMyActivityProposals());
  fails(await PW.setNewPassword("another-one-1"), /Profile page/);
});

test("an Admin can dismiss a request without changing anything", async () => {
  ok(await PW.requestPasswordReset(email));
  as("admin");
  ok(await PW.adminDismissPasswordReset(person));
  assert.deepEqual(requests(), []);
  assert.equal(passwords.has(person), false);
  assert.equal(get("profiles", person).must_change_password, undefined);
});

test("a new account made by an Admin must choose its own password at first sign-in", async () => {
  as("admin");
  const made = await A.grantUserAccess({ email: "new@school.test", full_name: "New", role: "sse", temporary_password: "Welcome-2026" });
  ok(made);
  assert.equal(get("profiles", "new-new@school.test").must_change_password, true);
  // Giving access to an existing sign-in account keeps its own password.
  accounts.set("old@school.test", "u-old");
  ok(await A.grantUserAccess({ email: "old@school.test", full_name: "Old", role: "sse" }));
  assert.equal(get("profiles", "u-old").must_change_password, undefined);
});

test("signed-out visitors cannot set a password without a temporary one", async () => {
  fails(await PW.setNewPassword("whatever-123"), /log in/);
});

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { as, col, fails, get, load, ok, reset, FUT } from "./helpers/fake-app.mjs";

const A = await load("actions/admin");
const B = await load("actions/bookings");
const P = await load("actions/profiles");

/** A stand-in for Firebase Authentication's user directory. */
let accounts;
beforeEach(() => {
  reset();
  accounts = new Map([["old@school.test", "u-old"]]);
  globalThis.__auth = {
    getUserByEmail: async (email) => {
      if (!accounts.has(email)) throw Object.assign(new Error("none"), { code: "auth/user-not-found" });
      return { uid: accounts.get(email) };
    },
    createUser: async ({ email, password }) => {
      assert.ok(password.length >= 8);
      const uid = "new-" + accounts.size;
      accounts.set(email, uid);
      return { uid };
    },
    deleteUser: async (uid) => {
      for (const [email, id] of accounts) if (id === uid) accounts.delete(email);
    },
  };
  col("profiles").set("u-chess", { id: "u-chess", role: "coordinator", club_name: "Chess Club", full_name: "Aye", email: "chess@school.test", is_active: true });
  as("admin");
});

const grant = (o = {}) =>
  A.grantUserAccess({ email: "new@school.test", full_name: "New Person", role: "coordinator", club_name: "Robotics Club", ...o });

test("an Admin creates a new club's account with a temporary password", async () => {
  fails(await grant(), /Enter a temporary password/);
  fails(await grant({ temporary_password: "short" }), /8 to 128/);
  const res = await grant({ temporary_password: "Welcome-2026" });
  ok(res);
  assert.equal(res.created, true);
  const uid = accounts.get("new@school.test");
  assert.equal(get("profiles", uid).club_name, "Robotics Club");
  assert.equal(get("profiles", uid).role, "coordinator");
});

test("an existing account gets access, but its password is never changed here", async () => {
  fails(await grant({ email: "old@school.test", temporary_password: "Welcome-2026" }), /already has a sign-in account/);
  ok(await grant({ email: "old@school.test" }));
  assert.equal(get("profiles", "u-old").club_name, "Robotics Club");
});

test("each club has one coordinator account, and coordinators need a club", async () => {
  fails(await grant({ club_name: "  chess   CLUB ", temporary_password: "Welcome-2026" }), /already has a coordinator account/);
  fails(await grant({ club_name: "", temporary_password: "Welcome-2026" }), /needs its club/);
  // Other roles need no club.
  ok(await grant({ role: "sse", club_name: "", temporary_password: "Welcome-2026" }));
  // A deactivated account frees its club for a new one.
  col("profiles").set("u-chess", { ...get("profiles", "u-chess"), is_active: false });
  ok(await grant({ email: "chess2@school.test", club_name: "Chess Club", temporary_password: "Welcome-2026" }));
});

test("only Admins create accounts or change clubs", async () => {
  as("coordinator");
  fails(await grant({ temporary_password: "Welcome-2026" }), /Forbidden/);
  fails(await P.adminSetClubName("u-chess", "Other"), /Forbidden/);
  assert.equal(accounts.has("new@school.test"), false);
  as("admin");
  col("profiles").set("u-music", { role: "coordinator", club_name: "Music Club", is_active: true });
  fails(await P.adminSetClubName("u-music", "Chess Club"), /already has a coordinator account/);
  fails(await P.adminSetClubName("u-music", ""), /needs its club/);
  ok(await P.adminSetClubName("u-music", "Music & Arts Club"));
  assert.equal(get("profiles", "u-music").club_name, "Music & Arts Club");
});

test("a coordinator's request always carries their own club", async () => {
  col("rooms").set("rclub", { id: "rclub", name: "Club Room", campus: "C1", building: "B", floor: 1, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" });
  as("coordinator", "u-chess");
  globalThis.__actor.profile.club_name = "Chess Club";
  const res = await B.createActivityProposal({ title: "Chess night", club_name: "Someone Else's Club", description: "Games", expected_attendees: 10, room_id: "rclub", activity_date: FUT, start_time: "09:00", end_time: "10:00" });
  ok(res);
  assert.equal(res.data.club_name, "Chess Club");
  // An account with no club cannot request until an Admin sets one.
  globalThis.__actor.profile.club_name = null;
  fails(await B.createActivityProposal({ title: "Chess night", club_name: "Any", description: "Games", expected_attendees: 10, room_id: "rclub", activity_date: FUT, start_time: "11:00", end_time: "12:00" }), /no club yet/);
});

test("a club's requests follow its account's club name", async () => {
  col("activity_proposals").set("p-old", { title: "Old request", club_name: "CC", coordinator_id: "u-chess", status: "approved" });
  col("activity_proposals").set("p-mine", { title: "Mine", club_name: "Chess Club", coordinator_id: "u-chess", status: "pending" });
  col("activity_proposals").set("p-other", { title: "Theirs", club_name: "Music Club", coordinator_id: "u-music", status: "pending" });
  ok(await P.adminSetClubName("u-chess", "Chess & Go Club"));
  assert.equal(get("activity_proposals", "p-old").club_name, "Chess & Go Club");
  assert.equal(get("activity_proposals", "p-mine").club_name, "Chess & Go Club");
  assert.equal(get("activity_proposals", "p-other").club_name, "Music Club");

  // An account made a coordinator brings its old requests under its club too.
  col("profiles").set("u-new", { role: "sse", club_name: "Drama Club", is_active: true });
  col("activity_proposals").set("p-drama", { title: "Play", club_name: "DC", coordinator_id: "u-new", status: "pending" });
  ok(await P.adminUpdateUserRole("u-new", "coordinator"));
  assert.equal(get("activity_proposals", "p-drama").club_name, "Drama Club");
});

import { beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { as, col, fails, get, load, reset, FUT } from "./helpers/fake-app.mjs";

const F = await load("lib/event-form");
const Z = await load("lib/zip");
const R = await load("lib/request-email");
const B = await load("actions/bookings");

const TEMPLATE = fs.readFileSync(new URL("../assets/event-request-form.docx", import.meta.url));
const SETTINGS = ["MS_GRAPH_TENANT_ID", "MS_GRAPH_CLIENT_ID", "MS_GRAPH_CLIENT_SECRET", "EVENT_REQUEST_EMAIL_FROM", "EVENT_REQUEST_EMAIL_TO"];

const proposal = (o = {}) => ({
  id: "p-mail", coordinator_id: "u-coordinator", coordinator_name: "Aye Aye", club_name: "Photography Club",
  title: "Night photo walk & <workshop>", description: "Basics of night photography.", expected_attendees: 18,
  room_id: "r1", room_name: "Studio Room", campus: "Panchan Tower", activity_date: "2099-03-06",
  start_time: "16:00", end_time: "18:00", status: "pending", organizer_name: "Aye Aye", organizer_role: "Club Coordinator",
  organizer_email: "aye@example.com", organizer_phone: "09 987 654 321", expected_budget: "50,000 MMK",
  suppliers: [{ name: "Golden Print", phone: "09 123 456 789" }], requested_equipment: ["Projector"],
  additional_requests: "Unlock by 3:30 PM.", created_at: "2099-01-01T00:00:00Z", updated_at: "2099-01-01T00:00:00Z", ...o,
});
const documentText = (docx) =>
  Z.readZipEntries(docx).get("word/document.xml").toString("utf8")
    .match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)
    .map((p) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""));

let sent;
const realFetch = globalThis.fetch;
beforeEach(() => {
  reset();
  sent = [];
  for (const name of SETTINGS) delete process.env[name];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://login.microsoftonline.com/")) {
      return new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }), { status: 200 });
    }
    sent.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return new Response(null, { status: 202 });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
const setUpEmail = () => {
  process.env.MS_GRAPH_TENANT_ID = "college.example";
  process.env.MS_GRAPH_CLIENT_ID = "client";
  process.env.MS_GRAPH_CLIENT_SECRET = "not-a-real-secret";
  process.env.EVENT_REQUEST_EMAIL_FROM = "rooms@college.example";
};

test("the form is filled beside its labels, and the rest of the file is kept", () => {
  const filled = F.fillEventRequestForm(TEMPLATE, R.requestFormAnswers(proposal()));
  const lines = documentText(filled);
  const line = (start) => lines.find((l) => l.replace(/\s+/g, " ").trim().startsWith(start));
  assert.match(line("Club/Society Name"), /: Photography Club$/);
  assert.match(line("Event Title"), /Night photo walk &amp; &lt;workshop&gt;$/);
  assert.match(line("Event Date"), /Friday,? 6 March 2099$/);
  assert.match(line("Event Time"), /4:00 PM – 6:00 PM$/);
  assert.match(line("Event Location"), /Studio Room, Panchan Tower$/);
  assert.ok(lines.includes("Basics of night photography."));
  assert.match(line("Supplier Ph No"), /09 123 456 789$/);
  assert.match(line("Additional Comments"), /Equipment: Projector\./);
  // The signatures stay blank for signing by hand.
  assert.deepEqual(lines.filter((l) => l.startsWith("Name :")), ["Name :Name :"]);
  const before = Z.readZipEntries(TEMPLATE);
  const after = Z.readZipEntries(filled);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  assert.ok(after.get("word/media/image1.png").equals(before.get("word/media/image1.png")));
});

test("without email settings the request is still saved, and marked not set up", async () => {
  col("activity_proposals").set("p-mail", proposal());
  const res = await R.emailRequestForm(globalThis.__db, "p-mail");
  assert.deepEqual(res, { status: "not_set_up", error: "Email is not set up yet." });
  assert.equal(get("activity_proposals", "p-mail").email_status, "not_set_up");
  assert.equal(sent.length, 0);
});

test("the form goes to the events team through Microsoft Graph", async () => {
  setUpEmail();
  col("activity_proposals").set("p-mail", proposal());
  const res = await R.emailRequestForm(globalThis.__db, "p-mail");
  assert.equal(res.status, "sent");
  const [mail] = sent;
  assert.equal(mail.url, "https://graph.microsoft.com/v1.0/users/rooms%40college.example/sendMail");
  assert.equal(mail.auth, "Bearer token");
  assert.deepEqual(mail.body.message.toRecipients, [{ emailAddress: { address: "event@strategyfirst.edu.mm" } }]);
  assert.deepEqual(mail.body.message.replyTo, [{ emailAddress: { address: "aye@example.com" } }]);
  assert.match(mail.body.message.subject, /Night photo walk/);
  assert.match(mail.body.message.body.content, /&lt;workshop&gt;/);
  const [file] = mail.body.message.attachments;
  assert.equal(file.name, "Event Request Form - Photography Club - 2099-03-06.docx");
  assert.ok(documentText(Buffer.from(file.contentBytes, "base64")).some((l) => l.endsWith("Photography Club")));
  assert.equal(get("activity_proposals", "p-mail").email_status, "sent");
});

test("a refused send is recorded, and staff can send it again", async () => {
  setUpEmail();
  col("activity_proposals").set("p-mail", proposal());
  globalThis.fetch = async (url) =>
    String(url).includes("login.microsoftonline.com")
      ? new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }))
      : new Response(JSON.stringify({ error: { code: "ErrorAccessDenied" } }), { status: 403 });
  const res = await R.emailRequestForm(globalThis.__db, "p-mail");
  assert.equal(res.status, "failed");
  assert.match(get("activity_proposals", "p-mail").email_error, /ErrorAccessDenied/);

  as("coordinator");
  fails(await B.resendRequestEmail("p-mail"), /Forbidden/);
  as("admin");
  globalThis.fetch = async (url) =>
    String(url).includes("login.microsoftonline.com")
      ? new Response(JSON.stringify({ access_token: "token", expires_in: 3600 }))
      : new Response(null, { status: 202 });
  const again = await B.resendRequestEmail("p-mail");
  assert.equal(again.success, true);
  assert.equal(get("activity_proposals", "p-mail").email_status, "sent");
});

test("a new request is emailed without making the coordinator wait", async () => {
  setUpEmail();
  col("rooms").set("rmail", { id: "rmail", name: "Mail Room", campus: "C1", building: "B", floor: 1, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" });
  as("coordinator");
  const res = await B.createActivityProposal({ title: "Chess night", club_name: "x", description: "Games", expected_attendees: 10, room_id: "rmail", activity_date: FUT, start_time: "09:00", end_time: "10:00" });
  assert.equal(res.error, null);
  // Sent after the reply; give it a moment.
  for (let i = 0; i < 50 && get("activity_proposals", res.data.id).email_status === undefined; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(get("activity_proposals", res.data.id).email_status, "sent");
  assert.equal(sent.length, 1);
});

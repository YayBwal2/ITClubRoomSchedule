/**
 * Read-only check of the live data. It never writes anything.
 *
 * Usage: fill in the Firebase Admin values in `.env.local`, then `npm run audit:data`.
 */
import fs from "node:fs";
import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { findProblems } from "./audit-lib.mjs";

if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");

const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
const account =
  rawJson && !rawJson.startsWith("your-")
    ? JSON.parse(rawJson)
    : {
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
      };

async function main() {
  initializeApp({ credential: cert(account) });
  const db = getFirestore();
  const read = async (name) =>
    (await db.collection(name).get()).docs.map((doc) => ({ ...doc.data(), id: doc.id }));

  const [profiles, proposals, schedules] = await Promise.all(
    ["profiles", "activity_proposals", "class_schedules"].map(read)
  );
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Yangon" }).format(new Date());
  const found = findProblems({ profiles, proposals, schedules }, today);

  const sections = [
    ["Upcoming double-bookings", found.doubleBookings],
    ["Bookings whose saved minutes differ from the times shown", found.hiddenTimes],
    ["Self-created profiles (check each person should have access)", found.selfCreated],
  ];
  for (const [title, items] of sections) {
    console.log(`\n${title}: ${items.length}`);
    for (const item of items) console.log(`  - ${item}`);
  }
}

main().catch((err) => {
  console.error("Audit failed:", err.message);
  process.exit(1);
});

/**
 * One-time fix: put every request made from a coordinator account under that
 * account's club. Requests made before one-account-per-club carry whatever
 * club name was typed then. Only `club_name` changes.
 *
 * Usage: `npm run relabel:clubs` lists what would change and writes nothing.
 *        `npm run relabel:clubs -- --apply` makes the change, after saving the
 *        old names to `relabel-backup-<time>.json` in the current folder.
 */
import fs from "node:fs";
import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { planClubRelabels } from "./audit-lib.mjs";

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
const apply = process.argv.includes("--apply");

async function main() {
  initializeApp({ credential: cert(account) });
  const db = getFirestore();
  const read = async (name) =>
    (await db.collection(name).get()).docs.map((doc) => ({ ...doc.data(), id: doc.id }));
  const [profiles, proposals] = await Promise.all(["profiles", "activity_proposals"].map(read));

  const changes = planClubRelabels({ profiles, proposals });
  console.log(`Requests to relabel: ${changes.length}`);
  for (const c of changes) console.log(`  - ${c.title}: "${c.from}" -> "${c.to}"`);
  if (!apply || changes.length === 0) {
    if (changes.length > 0) console.log("\nNothing written. Run again with --apply to make these changes.");
    return;
  }

  const backup = `relabel-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  fs.writeFileSync(backup, JSON.stringify(changes, null, 2));
  for (let i = 0; i < changes.length; i += 400) {
    const batch = db.batch();
    for (const c of changes.slice(i, i + 400)) {
      batch.update(db.collection("activity_proposals").doc(c.id), { club_name: c.to });
    }
    await batch.commit();
  }
  console.log(`\nRelabelled ${changes.length}. Old names saved in ${backup}.`);
}

main().catch((err) => {
  console.error("Relabel failed:", err.message);
  process.exit(1);
});

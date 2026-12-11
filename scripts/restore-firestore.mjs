/**
 * Puts CFSS data back from a backup made by backup-firestore.mjs.
 *
 * Without --apply it only lists what would change, and writes nothing.
 * With --apply it writes back every document that is missing or different,
 * so deleted or damaged records return as they were. Records created after
 * the backup are left alone. Sign-in accounts are not restored (they are in
 * the backup only as a list).
 *
 * Usage:
 *   node scripts/restore-firestore.mjs <backup.json.gz>                        # see what would change
 *   node scripts/restore-firestore.mjs <backup.json.gz> --only rooms,class_schedules
 *   node scripts/restore-firestore.mjs <backup.json.gz> --apply --project <project-id>
 */
import fs from "node:fs";
import zlib from "node:zlib";
import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { fromPlain, sameData } from "./backup-lib.mjs";

const file = process.argv[2];
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const apply = process.argv.includes("--apply");
// Short-lived records that should never come back.
const SKIP = new Set(["rate_limits"]);

if (!file || !fs.existsSync(file)) {
  console.error("Give a backup file, for example: node scripts/restore-firestore.mjs ~/backups/cfss-2026-12-11_0200.json.gz");
  process.exit(1);
}
if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");
const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
const account = rawJson && !rawJson.startsWith("your-") ? JSON.parse(rawJson) : {
  projectId: process.env.FIREBASE_PROJECT_ID,
  clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
  privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
};
const projectId = account.projectId ?? account.project_id;

async function main() {
  const backup = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  if (backup.project !== projectId) throw new Error(`This backup is from project "${backup.project}", but this server uses "${projectId}".`);
  if (apply && arg("--project") !== projectId) throw new Error(`To write, add --project ${projectId} to confirm.`);
  const only = arg("--only")?.split(",").map((s) => s.trim()).filter(Boolean);

  const db = getFirestore(initializeApp({ credential: cert(account) }));
  console.log(`Backup made ${backup.made_at}. ${apply ? "Restoring" : "Checking (nothing is written)"}...`);
  let total = 0;
  for (const [name, docs] of Object.entries(backup.collections)) {
    if (SKIP.has(name) || (only && !only.includes(name))) continue;
    const live = new Map((await db.collection(name).get()).docs.map((d) => [d.id, d.data()]));
    const changes = Object.entries(docs).filter(([id, data]) => !live.has(id) || !sameData(live.get(id), fromPlain(data)));
    const missing = changes.filter(([id]) => !live.has(id)).length;
    const newer = [...live.keys()].filter((id) => !(id in docs)).length;
    console.log(`  ${name}: ${missing} missing, ${changes.length - missing} different, ${newer} newer than the backup (left alone)`);
    total += changes.length;
    if (apply) {
      for (let i = 0; i < changes.length; i += 400) {
        const batch = db.batch();
        for (const [id, data] of changes.slice(i, i + 400)) batch.set(db.collection(name).doc(id), fromPlain(data));
        await batch.commit();
      }
    }
  }
  console.log(apply ? `Restored ${total} records.` : `${total} records would be restored. Run again with --apply --project ${projectId} to do it.`);
}

main().catch((err) => {
  console.error("Restore stopped:", err.message);
  process.exit(1);
});

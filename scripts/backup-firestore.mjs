/**
 * Saves a copy of all CFSS data: every Firestore collection, plus the list of
 * sign-in accounts (no passwords). Writes one compressed file and keeps the
 * newest ones. Only reads from Firebase.
 *
 * Usage: node scripts/backup-firestore.mjs [--out <folder>] [--keep 30]
 * On the server it runs every night from ~/backup.sh (see deploy/backup.sh).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { oldBackups, toPlain } from "./backup-lib.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const outDir = path.resolve(arg("--out", "backups"));
const keep = Number(arg("--keep", "30"));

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
  const app = initializeApp({ credential: cert(account) });
  const db = getFirestore(app);
  const started = new Date();

  const collections = {};
  for (const ref of await db.listCollections()) {
    const snap = await ref.get();
    collections[ref.id] = Object.fromEntries(snap.docs.map((d) => [d.id, toPlain(d.data())]));
  }

  const users = [];
  let page;
  do {
    page = await getAuth(app).listUsers(1000, page?.pageToken);
    for (const u of page.users) {
      users.push({ uid: u.uid, email: u.email ?? null, disabled: u.disabled,
        created: u.metadata.creationTime, last_sign_in: u.metadata.lastSignInTime ?? null });
    }
  } while (page.pageToken);

  const backup = { project: account.projectId ?? account.project_id, made_at: started.toISOString(), collections, auth_users: users };
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(outDir, 0o700);
  const stamp = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Yangon", dateStyle: "short", timeStyle: "short" })
    .format(started).replace(" ", "_").replace(":", "");
  const file = path.join(outDir, `cfss-${stamp}.json.gz`);
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(backup)), { mode: 0o600 });

  for (const name of oldBackups(fs.readdirSync(outDir), keep)) fs.rmSync(path.join(outDir, name));

  const counts = Object.entries(collections).map(([c, docs]) => `${c} ${Object.keys(docs).length}`).join(", ");
  console.log(`${started.toISOString()} saved ${path.basename(file)} (${(fs.statSync(file).size / 1024).toFixed(0)} KB): ${counts}, sign-in accounts ${users.length}`);
}

main().catch((err) => {
  console.error(`${new Date().toISOString()} BACKUP FAILED: ${err.message}`);
  process.exit(1);
});

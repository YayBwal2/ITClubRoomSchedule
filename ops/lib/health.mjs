/**
 * Gathers the server's health for the IT club maintenance site. Only reads;
 * runBackup() runs the same backup as the nightly job.
 *
 * Settings come from the environment (see itclub-ops.service):
 *   SITES          name=url pairs to check, comma-separated
 *   SERVICES       systemd services to report on, comma-separated
 *   LOG_DIR        Caddy visit logs              (default /var/log/caddy)
 *   CFSS_DIR       the CFSS app folder           (default /var/www/cfss)
 *   BACKUP_DIR     CFSS backups                  (default /home/cfss/backups)
 *   APP_ERROR_LOG  CFSS error log                (default /home/cfss/.pm2/logs/cfss-error.log)
 *   UFW_LOG, AUTH_LOG  firewall and sign-in logs (default /var/log/ufw.log, /var/log/auth.log)
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { summarizeVisits } from "./visit-log.mjs";
import { summarizeFirewall, summarizeSsh } from "./security-log.mjs";

const env = process.env;
const LOG_DIR = env.LOG_DIR || "/var/log/caddy";
const CFSS_DIR = env.CFSS_DIR || "/var/www/cfss";
const BACKUP_DIR = env.BACKUP_DIR || "/home/cfss/backups";
const APP_ERROR_LOG = env.APP_ERROR_LOG || "/home/cfss/.pm2/logs/cfss-error.log";
const SITE_NAMES = { cfss: "CFSS", inventory: "School inventory", itclub: "This maintenance site" };
const TAIL = 8 * 1024 * 1024;

const list = (value) => (value || "").split(",").map((s) => s.trim()).filter(Boolean);

function run(file, args, timeout = 10_000, cwd = undefined) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, cwd }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}`.trim() }));
  });
}

async function readTail(file, bytes = TAIL) {
  const handle = await fs.open(file, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    await handle.close();
  }
}

async function machine() {
  let availableMb = Math.round(os.freemem() / 1048576);
  try {
    const kb = Number(/MemAvailable:\s+(\d+)/.exec(await fs.readFile("/proc/meminfo", "utf8"))?.[1]);
    if (kb) availableMb = Math.round(kb / 1024);
  } catch {}
  let disk = null;
  try {
    const s = await fs.statfs("/");
    disk = { totalGb: +((s.blocks * s.bsize) / 1e9).toFixed(1), freeGb: +((s.bavail * s.bsize) / 1e9).toFixed(1) };
  } catch {}
  const restartNeeded = await fs.access("/var/run/reboot-required").then(() => true, () => false);
  const updates = await fs
    .readFile("/var/lib/update-notifier/updates-available", "utf8")
    .then((t) => t.split("\n").find((l) => /can be applied/.test(l))?.trim() ?? null, () => null);
  return {
    hostname: os.hostname(),
    kernel: os.release(),
    upSince: new Date(Date.now() - os.uptime() * 1000).toISOString(),
    load: os.loadavg().map((n) => +n.toFixed(2)),
    cpus: os.cpus().length,
    memory: { totalMb: Math.round(os.totalmem() / 1048576), availableMb },
    disk,
    restartNeeded,
    updates,
  };
}

async function services() {
  const names = list(env.SERVICES);
  if (!names.length) return [];
  const { out } = await run("systemctl", ["is-active", ...names]);
  const states = out.split("\n");
  return names.map((name, i) => ({ name, state: states[i] || "unknown" }));
}

async function sites() {
  const pairs = list(env.SITES).map((p) => {
    const [name, url] = p.includes("=") ? p.split("=") : [p, p];
    return { name, url };
  });
  return Promise.all(
    pairs.map(async ({ name, url }) => {
      const started = Date.now();
      try {
        const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) });
        return { name, url, status: res.status, ms: Date.now() - started };
      } catch {
        return { name, url, status: null, ms: null };
      }
    })
  );
}

async function visits() {
  let files;
  try {
    files = (await fs.readdir(LOG_DIR)).filter((f) => /^[a-z0-9_-]+\.log$/i.test(f)).sort();
  } catch {
    return [{ site: "Visit logs", summary: null, note: `No visit logs found in ${LOG_DIR}.` }];
  }
  return Promise.all(
    files.map(async (file) => {
      const key = file.replace(/\.log$/, "");
      try {
        const text = await readTail(path.join(LOG_DIR, file));
        return { site: SITE_NAMES[key] ?? key, summary: summarizeVisits(text.split("\n").filter(Boolean)) };
      } catch {
        return { site: SITE_NAMES[key] ?? key, summary: null, note: "This log cannot be read." };
      }
    })
  );
}

async function security() {
  const lines = (file) => readTail(file).then((t) => t.split("\n"), () => null);
  const [ufw, auth] = await Promise.all([lines(env.UFW_LOG || "/var/log/ufw.log"), lines(env.AUTH_LOG || "/var/log/auth.log")]);
  return {
    firewall: ufw ? summarizeFirewall(ufw) : null,
    ssh: auth ? summarizeSsh(auth) : null,
  };
}

async function backups() {
  try {
    const names = (await fs.readdir(BACKUP_DIR)).filter((n) => /^cfss-.*\.json\.gz$/.test(n)).sort();
    const newest = names.at(-1);
    const latest = newest
      ? await fs.stat(path.join(BACKUP_DIR, newest)).then((s) => ({ name: newest, at: s.mtime.toISOString(), kb: Math.round(s.size / 1024) }))
      : null;
    const log = await fs.readFile(path.join(BACKUP_DIR, "backup.log"), "utf8").catch(() => "");
    return { found: true, count: names.length, latest, lastLog: log.split("\n").filter((l) => /saved|FAILED/.test(l)).at(-1) ?? null };
  } catch {
    return { found: false, count: 0, latest: null, lastLog: null };
  }
}

async function appErrors() {
  try {
    return (await readTail(APP_ERROR_LOG, 64 * 1024))
      .replace(/\x1b\[[0-9;]*m/g, "")
      .split("\n")
      .filter((l) => l.trim())
      .slice(-12)
      .map((l) => (l.length > 300 ? `${l.slice(0, 297)}…` : l));
  } catch {
    return [];
  }
}

export async function getHealth() {
  const [m, svc, s, v, sec, b, e] = await Promise.all([machine(), services(), sites(), visits(), security(), backups(), appErrors()]);
  return { checkedAt: new Date().toISOString(), machine: m, services: svc, sites: s, visits: v, security: sec, backups: b, appErrors: e };
}

export async function runBackup() {
  // From the CFSS folder: the script reads its Firebase settings there.
  const { ok, out } = await run(process.execPath, [path.join(CFSS_DIR, "scripts/backup-firestore.mjs"), "--out", BACKUP_DIR, "--keep", "30"], 120_000, CFSS_DIR);
  const line = out.split("\n").filter((l) => /saved|FAILED/.test(l)).join("\n");
  await fs.appendFile(path.join(BACKUP_DIR, "backup.log"), `${out}\n`).catch(() => undefined);
  return { ok, message: line.replace(/^\S+\s/, "") || (ok ? "Backup saved." : "The backup did not finish.") };
}

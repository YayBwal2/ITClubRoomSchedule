"use server";

/**
 * Server health for Admins: the machine, both websites, visits, backups and
 * recent app errors. It only reads, except "Back up now", which runs the same
 * backup as the nightly job. There is deliberately no restart, shell or
 * clean-up button: those stay on the server itself (SSH and ~/check.sh).
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { headers } from "next/headers";
import { errorMessage, requireActor } from "@/lib/firebase/action-helpers";
import { isRateLimited } from "@/lib/rate-limit";
import { summarizeVisits, VisitSummary } from "@/lib/visit-log";

const ADMIN_ONLY = "Forbidden: Only Admins can see the server's health.";
const LOG_DIR = process.env.CADDY_LOG_DIR || "/var/log/caddy";
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(os.homedir(), "backups");
const ERROR_LOG = process.env.APP_ERROR_LOG || path.join(os.homedir(), ".pm2/logs/cfss-error.log");
/** Names for log files; any other file is shown by its own name. */
const SITE_NAMES: Record<string, string> = { cfss: "CFSS", inventory: "Other project" };
/** Only the end of each log is read, so a huge log cannot slow the page down. */
const LOG_TAIL_BYTES = 8 * 1024 * 1024;

export interface ServerHealth {
  checkedAt: string;
  machine: {
    hostname: string;
    kernel: string;
    upSince: string;
    load: number[];
    cpus: number;
    memory: { totalMb: number; availableMb: number };
    disk: { totalGb: number; freeGb: number } | null;
    restartNeeded: boolean;
    updates: string | null;
    node: string;
  };
  sites: { name: string; url: string; status: number | null; ms: number | null }[];
  visits: { site: string; summary: VisitSummary | null; note?: string }[];
  backups: { count: number; latest: { name: string; at: string; kb: number } | null; lastLog: string | null; folderFound: boolean };
  appErrors: string[];
}

async function readTail(file: string, bytes: number): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8");
    // Drop a first line that was cut in half.
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    await handle.close();
  }
}

async function memory() {
  const totalMb = Math.round(os.totalmem() / 1048576);
  try {
    // "Available" counts memory the system can free at once, unlike os.freemem().
    const info = await fs.readFile("/proc/meminfo", "utf8");
    const kb = Number(/MemAvailable:\s+(\d+)/.exec(info)?.[1]);
    if (kb) return { totalMb, availableMb: Math.round(kb / 1024) };
  } catch {}
  return { totalMb, availableMb: Math.round(os.freemem() / 1048576) };
}

async function disk() {
  try {
    const s = await fs.statfs("/");
    return { totalGb: +((s.blocks * s.bsize) / 1e9).toFixed(1), freeGb: +((s.bavail * s.bsize) / 1e9).toFixed(1) };
  } catch {
    return null;
  }
}

async function checkSite(url: string) {
  const started = Date.now();
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000), cache: "no-store" });
    return { status: res.status, ms: Date.now() - started };
  } catch {
    return { status: null, ms: null };
  }
}

async function siteList(): Promise<{ name: string; url: string }[]> {
  const configured = (process.env.HEALTH_CHECK_URLS || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//.test(s));
  if (configured.length) {
    return configured.map((url) => ({ name: new URL(url).host, url }));
  }
  // Default: this website itself, at the address it was opened with.
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto")?.split(",")[0] ?? (/^(localhost|127\.)/.test(host ?? "") ? "http" : "https");
  return host ? [{ name: host, url: `${proto}://${host}/login` }] : [];
}

async function visitSummaries(): Promise<ServerHealth["visits"]> {
  let files: string[];
  try {
    files = (await fs.readdir(LOG_DIR)).filter((f) => /^[a-z0-9_-]+\.log$/i.test(f)).sort();
  } catch {
    return [{ site: "Visit logs", summary: null, note: `No visit logs found in ${LOG_DIR}.` }];
  }
  return Promise.all(
    files.map(async (file) => {
      const key = file.replace(/\.log$/, "");
      const site = SITE_NAMES[key] ?? key;
      try {
        const text = await readTail(path.join(LOG_DIR, file), LOG_TAIL_BYTES);
        return { site, summary: summarizeVisits(text.split("\n").filter(Boolean)) };
      } catch {
        return { site, summary: null, note: "This log cannot be read by the app." };
      }
    })
  );
}

async function backupInfo(): Promise<ServerHealth["backups"]> {
  try {
    const names = (await fs.readdir(BACKUP_DIR)).filter((n) => /^cfss-.*\.json\.gz$/.test(n)).sort();
    const newest = names.at(-1);
    const latest = newest
      ? await fs.stat(path.join(BACKUP_DIR, newest)).then((s) => ({ name: newest, at: s.mtime.toISOString(), kb: Math.round(s.size / 1024) }))
      : null;
    const log = await fs.readFile(path.join(BACKUP_DIR, "backup.log"), "utf8").catch(() => "");
    const lastLog = log.split("\n").filter((l) => /saved|FAILED/.test(l)).at(-1) ?? null;
    return { count: names.length, latest, lastLog, folderFound: true };
  } catch {
    return { count: 0, latest: null, lastLog: null, folderFound: false };
  }
}

async function appErrors(): Promise<string[]> {
  try {
    const text = await readTail(ERROR_LOG, 64 * 1024);
    return text
      .replace(/\x1b\[[0-9;]*m/g, "")
      .split("\n")
      .filter((l) => l.trim())
      .slice(-12)
      .map((l) => (l.length > 300 ? `${l.slice(0, 297)}…` : l));
  } catch {
    return [];
  }
}

export async function getServerHealth(): Promise<{ data: ServerHealth | null; error: string | null }> {
  try {
    const auth = await requireActor(["admin"], ADMIN_ONLY);
    if (!auth.ok) return { data: null, error: auth.error };

    const sites = await siteList();
    const [mem, space, restartNeeded, updates, checks, visits, backups, errors] = await Promise.all([
      memory(),
      disk(),
      fs.access("/var/run/reboot-required").then(() => true, () => false),
      fs
        .readFile("/var/lib/update-notifier/updates-available", "utf8")
        .then((t) => t.split("\n").find((l) => /can be applied/.test(l))?.trim() ?? null, () => null),
      Promise.all(sites.map((s) => checkSite(s.url))),
      visitSummaries(),
      backupInfo(),
      appErrors(),
    ]);

    return {
      data: {
        checkedAt: new Date().toISOString(),
        machine: {
          hostname: os.hostname(),
          kernel: os.release(),
          upSince: new Date(Date.now() - os.uptime() * 1000).toISOString(),
          load: os.loadavg().map((n) => +n.toFixed(2)),
          cpus: os.cpus().length,
          memory: mem,
          disk: space,
          restartNeeded,
          updates,
          node: process.version,
        },
        sites: sites.map((s, i) => ({ ...s, ...checks[i] })),
        visits,
        backups,
        appErrors: errors,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: errorMessage(err, "Failed to check the server") };
  }
}

/** Run the nightly backup now, for example before a big change. */
export async function runBackupNow(): Promise<{ success: boolean; error: string | null; message?: string }> {
  try {
    const auth = await requireActor(["admin"], ADMIN_ONLY);
    if (!auth.ok) return { success: false, error: auth.error };
    if (await isRateLimited(auth.db, "server-backup", 3, 10 * 60_000)) {
      return { success: false, error: "A backup was just made. Please wait a few minutes." };
    }
    const script = path.join(process.cwd(), "scripts/backup-firestore.mjs");
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        [script, "--out", BACKUP_DIR, "--keep", "30"],
        { cwd: process.cwd(), timeout: 120_000 },
        (err, stdout, stderr) => {
          const text = `${stdout}${stderr}`.split("\n").filter((l) => /saved|FAILED/.test(l)).join("\n");
          fs.appendFile(path.join(BACKUP_DIR, "backup.log"), `${stdout}${stderr}`).catch(() => undefined);
          return err ? reject(new Error(text || "The backup did not finish.")) : resolve(text);
        }
      );
    });
    return { success: true, error: null, message: output.replace(/^\S+\s/, "") || "Backup saved." };
  } catch (err) {
    return { success: false, error: errorMessage(err, "The backup could not be made") };
  }
}

/**
 * Summaries of Caddy's visit logs (one JSON object per line) for the Server
 * health page, and warnings for unusual patterns such as floods and scanning.
 */

export interface VisitSummary {
  /** Requests in the last hour and the last 24 hours */
  lastHour: number;
  lastDay: number;
  /** Different visitor addresses in the last 24 hours */
  visitors: number;
  /** Busiest visitors in the last 24 hours */
  topVisitors: { ip: string; requests: number; share: number; notFound: number }[];
  /** Most requested pages in the last 24 hours */
  topPages: { path: string; requests: number }[];
  /** Answers by kind in the last 24 hours: 2xx ok, 3xx redirect, 4xx refused or missing, 5xx server error */
  statuses: { ok: number; redirect: number; refused: number; serverError: number };
  /** The minute with the most requests in the last 24 hours */
  busiestMinute: { at: string; requests: number } | null;
  /** Slowest answers in the last hour, in milliseconds (95th percentile) */
  slowMs: number | null;
  warnings: string[];
}

interface Visit {
  ts: number; // milliseconds
  ip: string;
  path: string;
  status: number;
  ms: number;
}

/** Thresholds for warnings. A school site sees far less than this. */
export const LIMITS = {
  floodPerMinute: 300,
  oneVisitorShare: 0.4,
  oneVisitorMinimum: 500,
  scanningNotFound: 100,
  serverErrors: 20,
};

function parse(line: string): Visit | null {
  try {
    const entry = JSON.parse(line);
    const request = entry?.request ?? {};
    const ts = Number(entry?.ts) * 1000;
    if (!Number.isFinite(ts)) return null;
    const uri = String(request.uri ?? "");
    return {
      ts,
      ip: String(request.client_ip || request.remote_ip || "unknown"),
      // Without the query string, which may hold search words or tokens.
      path: uri.split("?")[0] || "/",
      status: Number(entry?.status) || 0,
      ms: Math.round(Number(entry?.duration ?? 0) * 1000),
    };
  } catch {
    return null;
  }
}

/** Groups Next.js's own files so they do not crowd out real pages. */
function pageOf(path: string): string {
  if (path.startsWith("/_next/")) return "/_next/… (app files)";
  return path.length > 60 ? `${path.slice(0, 57)}…` : path;
}

export function summarizeVisits(lines: readonly string[], now = Date.now()): VisitSummary {
  const dayAgo = now - 24 * 3600_000;
  const hourAgo = now - 3600_000;
  const visits = lines.map(parse).filter((v): v is Visit => v !== null && v.ts >= dayAgo && v.ts <= now + 60_000);

  const byIp = new Map<string, { requests: number; notFound: number }>();
  const byPage = new Map<string, number>();
  const byMinute = new Map<number, number>();
  const statuses = { ok: 0, redirect: 0, refused: 0, serverError: 0 };
  const hourTimes: number[] = [];
  let lastHour = 0;

  for (const v of visits) {
    const ip = byIp.get(v.ip) ?? { requests: 0, notFound: 0 };
    ip.requests += 1;
    if (v.status === 404) ip.notFound += 1;
    byIp.set(v.ip, ip);
    const page = pageOf(v.path);
    byPage.set(page, (byPage.get(page) ?? 0) + 1);
    const minute = Math.floor(v.ts / 60_000);
    byMinute.set(minute, (byMinute.get(minute) ?? 0) + 1);
    if (v.status >= 500) statuses.serverError += 1;
    else if (v.status >= 400) statuses.refused += 1;
    else if (v.status >= 300) statuses.redirect += 1;
    else statuses.ok += 1;
    if (v.ts >= hourAgo) {
      lastHour += 1;
      hourTimes.push(v.ms);
    }
  }

  const total = visits.length;
  const topVisitors = [...byIp.entries()]
    .sort((a, b) => b[1].requests - a[1].requests)
    .slice(0, 6)
    .map(([ip, c]) => ({ ip, requests: c.requests, share: total ? c.requests / total : 0, notFound: c.notFound }));
  const topPages = [...byPage.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([path, requests]) => ({ path, requests }));
  let busiestMinute: VisitSummary["busiestMinute"] = null;
  for (const [minute, requests] of byMinute) {
    if (!busiestMinute || requests > busiestMinute.requests) {
      busiestMinute = { at: new Date(minute * 60_000).toISOString(), requests };
    }
  }
  hourTimes.sort((a, b) => a - b);
  const slowMs = hourTimes.length ? hourTimes[Math.min(hourTimes.length - 1, Math.floor(hourTimes.length * 0.95))] : null;

  const warnings: string[] = [];
  if (busiestMinute && busiestMinute.requests >= LIMITS.floodPerMinute) {
    warnings.push(`Possible flood: ${busiestMinute.requests} requests in one minute.`);
  }
  for (const v of topVisitors) {
    if (v.requests >= LIMITS.oneVisitorMinimum && v.share >= LIMITS.oneVisitorShare) {
      warnings.push(`One visitor (${v.ip}) made ${Math.round(v.share * 100)}% of all requests (${v.requests}).`);
    }
    if (v.notFound >= LIMITS.scanningNotFound) {
      warnings.push(`${v.ip} asked for ${v.notFound} pages that do not exist: probably a scanner looking for weak spots.`);
    }
  }
  if (statuses.serverError >= LIMITS.serverErrors) {
    warnings.push(`${statuses.serverError} requests failed with a server error in the last 24 hours.`);
  }

  return {
    lastHour,
    lastDay: total,
    visitors: byIp.size,
    topVisitors,
    topPages,
    statuses,
    busiestMinute,
    slowMs,
    warnings,
  };
}

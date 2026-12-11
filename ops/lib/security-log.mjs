/**
 * Summaries of the firewall log (ufw) and the SSH sign-in log (auth.log) for
 * the last 24 hours. Pure functions: give them lines, get numbers back.
 */

const DAY = 24 * 3600_000;

/** "2026-12-11T05:24:58.443245+00:00 host ..." -> milliseconds, or NaN */
const timeOf = (line) => Date.parse(line.slice(0, 32).split(" ")[0]);

const top = (counts, n) =>
  [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);

/** Attempts the firewall blocked: how many, which ports, from where. */
export function summarizeFirewall(lines, now = Date.now()) {
  const ports = new Map();
  const sources = new Map();
  let blocked = 0;
  let outgoing = 0;
  for (const line of lines) {
    if (!line.includes("[UFW BLOCK]")) continue;
    const t = timeOf(line);
    if (!(t >= now - DAY && t <= now + 60_000)) continue;
    blocked += 1;
    if (/IN= OUT=eth\d/.test(line)) outgoing += 1;
    const port = /DPT=(\d+)/.exec(line)?.[1];
    const src = /SRC=([0-9a-f.:]+)/.exec(line)?.[1];
    if (port) ports.set(port, (ports.get(port) ?? 0) + 1);
    if (src) sources.set(src, (sources.get(src) ?? 0) + 1);
  }
  return {
    blocked,
    // Blocked traffic leaving the server would be a bad sign.
    outgoing,
    topPorts: top(ports, 6).map(([port, count]) => ({ port: Number(port), count })),
    topSources: top(sources, 5).map(([ip, count]) => ({ ip, count })),
  };
}

/** SSH: failed guesses, and every successful sign-in with how it was done. */
export function summarizeSsh(lines, now = Date.now()) {
  const sources = new Map();
  const signIns = [];
  let failed = 0;
  for (const line of lines) {
    if (!line.includes("sshd[")) continue;
    const t = timeOf(line);
    if (!(t >= now - DAY && t <= now + 60_000)) continue;
    const ok = /Accepted (\w+) for (\S+) from ([0-9a-f.:]+)/.exec(line);
    if (ok) {
      signIns.push({ at: new Date(t).toISOString(), method: ok[1], user: ok[2], ip: ok[3] });
      continue;
    }
    const bad = /(?:Failed \w+ for (?:invalid user )?\S+|Invalid user \S* ?) from ([0-9a-f.:]+)/.exec(line);
    if (bad) {
      failed += 1;
      sources.set(bad[1], (sources.get(bad[1]) ?? 0) + 1);
    }
  }
  return {
    failed,
    topSources: top(sources, 5).map(([ip, count]) => ({ ip, count })),
    signIns: signIns.slice(-15).reverse(),
    passwordSignIns: signIns.filter((s) => s.method === "password").length,
  };
}

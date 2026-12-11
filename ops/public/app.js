// IT club maintenance site. Everything from the server is shown as plain text
// (textContent), never as HTML: log lines can contain anything a visitor typed.

const $ = (id) => document.getElementById(id);

/** h("td", { class: "num" }, "12") -> element. Children are text or elements. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

const when = (iso) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Yangon" }).format(new Date(iso));
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  return hrs < 48 ? `${hrs} h ago` : `${Math.round(hrs / 24)} days ago`;
}
const WORD = { good: "OK", watch: "Check", bad: "Problem" };

function tile(label, value, note, level) {
  return h("div", { class: "tile" },
    h("div", { class: "row" }, h("span", {}, label), h("span", { class: `badge ${level}` }, WORD[level])),
    h("div", { class: "value" }, value),
    note ? h("div", { class: "note" }, note) : null);
}

function table(head, rows) {
  return h("table", {}, h("thead", {}, h("tr", {}, head.map((t) => h("th", {}, t)))),
    h("tbody", {}, rows.map((r) => h("tr", {}, r.map(([text, cls]) => h("td", { class: cls }, text))))));
}

function render(d) {
  const m = d.machine;
  $("member").textContent = d.member ? `Signed in as ${d.member}` : "";
  $("status").textContent = `Checked ${when(d.checkedAt)} · refreshes every minute`;

  // Summary tiles
  const down = d.sites.filter((s) => s.status === null || s.status >= 500);
  const stopped = d.services.filter((s) => s.state !== "active");
  const usedPct = m.disk ? Math.round(((m.disk.totalGb - m.disk.freeGb) / m.disk.totalGb) * 100) : null;
  const backupH = d.backups.latest ? (Date.now() - new Date(d.backups.latest.at).getTime()) / 3600000 : null;
  const backupFailed = Boolean(d.backups.lastLog && d.backups.lastLog.includes("FAILED"));
  const warnings = d.visits.reduce((n, v) => n + (v.summary ? v.summary.warnings.length : 0), 0);
  const fw = d.security.firewall, ssh = d.security.ssh;
  $("tiles").replaceChildren(
    tile("Websites", `${d.sites.length - down.length} of ${d.sites.length} up`,
      d.sites.map((s) => `${s.name}: ${s.status ?? "no answer"}${s.ms !== null ? `, ${s.ms} ms` : ""}`).join(" · "),
      down.length ? "bad" : "good"),
    tile("Services", stopped.length ? `${stopped.length} stopped` : `${d.services.length} running`,
      stopped.map((s) => `${s.name}: ${s.state}`).join(" · ") || "Everything is running", stopped.length ? "bad" : "good"),
    tile("Unusual visits (24 h)", warnings ? `${warnings} warning${warnings === 1 ? "" : "s"}` : "None",
      "Floods, scanners, one visitor doing too much", warnings ? "watch" : "good"),
    tile("Last backup", d.backups.latest ? ago(d.backups.latest.at) : "None yet",
      d.backups.found ? `${d.backups.count} kept` : "Backup folder not readable",
      backupFailed || backupH === null || backupH > 50 ? "bad" : backupH > 26 ? "watch" : "good"),
    tile("Firewall (24 h)", fw ? `${fw.blocked.toLocaleString()} blocked` : "Log not readable",
      fw ? (fw.outgoing ? `${fw.outgoing} blocked going OUT of the server!` : "Bots knocking on closed ports: normal") : null,
      !fw ? "watch" : fw.outgoing ? "bad" : "good"),
    tile("SSH sign-ins (24 h)", ssh ? `${ssh.failed.toLocaleString()} failed` : "Log not readable",
      ssh ? `${ssh.signIns.length} succeeded, ${ssh.passwordSignIns} with a password` : null,
      !ssh ? "watch" : ssh.passwordSignIns ? "watch" : "good"),
    tile("Disk", usedPct === null ? "Unknown" : `${usedPct}% used`, m.disk ? `${m.disk.freeGb} GB free of ${m.disk.totalGb} GB` : null,
      usedPct === null ? "watch" : usedPct >= 90 ? "bad" : usedPct >= 80 ? "watch" : "good"),
    tile("Memory", `${m.memory.availableMb} MB free`, `of ${m.memory.totalMb} MB`,
      m.memory.availableMb < 100 ? "bad" : m.memory.availableMb < 200 ? "watch" : "good"),
    tile("Load", m.load[0].toFixed(2), `last 1, 5, 15 min: ${m.load.join(", ")} · ${m.cpus} CPU`,
      m.load[1] > m.cpus * 2 ? "bad" : m.load[1] > m.cpus ? "watch" : "good"),
    tile("Updates", m.restartNeeded ? "Restart needed" : m.updates || "Up to date",
      `Up since ${when(m.upSince)} · Linux ${m.kernel}`, m.restartNeeded ? "watch" : "good"),
  );

  // Services
  $("services").hidden = !d.services.length;
  $("services").querySelector(".chips").replaceChildren(
    ...d.services.map((s) => h("span", { class: `chip ${s.state === "active" ? "good" : "bad"}` }, `${s.name}: ${s.state}`)));

  // Visits per site
  $("visits").replaceChildren(...d.visits.map(({ site, summary, note }) => {
    if (!summary) return h("section", { class: "card" }, h("h2", {}, `Visits: ${site}`), h("p", { class: "muted" }, note || "No data."));
    const s = summary;
    return h("section", { class: "card" },
      h("h2", {}, `Visits: ${site}`),
      h("p", { class: "muted" }, `${s.lastHour} requests in the last hour · ${s.lastDay} in 24 h from ${s.visitors} addresses`),
      s.warnings.length ? h("ul", { class: "warn", role: "alert" }, s.warnings.map((w) => h("li", {}, w)))
        : h("p", { class: "calm" }, "Nothing unusual in the last 24 hours."),
      h("div", { class: "stats" },
        [["Answered", s.statuses.ok], ["Redirected", s.statuses.redirect], ["Refused or not found", s.statuses.refused], ["Server errors", s.statuses.serverError]]
          .map(([label, n]) => h("div", { class: "stat" }, h("span", {}, label), h("b", {}, n)))),
      h("p", { class: "muted" },
        `Busiest minute: ${s.busiestMinute ? `${s.busiestMinute.requests} requests at ${when(s.busiestMinute.at)}` : "no visits yet"}` +
        (s.slowMs !== null ? ` · slowest answers in the last hour: about ${s.slowMs} ms` : "")),
      h("details", {}, h("summary", {}, "Busiest visitors and pages"),
        h("div", { class: "cols" },
          table(["Visitor address", "Requests", "Not found"],
            s.topVisitors.map((v) => [[v.ip, "mono"], [`${v.requests} (${Math.round(v.share * 100)}%)`, "num"], [v.notFound, "num"]])),
          table(["Page", "Requests"], s.topPages.map((p) => [[p.path, "mono"], [p.requests, "num"]])))));
  }));

  // Security
  const cols = [];
  if (fw) cols.push(h("div", {},
    h("h3", {}, "Firewall: most tried ports"),
    table(["Port", "Blocked"], fw.topPorts.map((p) => [[p.port, "num"], [p.count, "num"]])),
    h("h3", {}, "Firewall: busiest sources"),
    table(["Address", "Blocked"], fw.topSources.map((p) => [[p.ip, "mono"], [p.count, "num"]]))));
  if (ssh) cols.push(h("div", {},
    h("h3", {}, "Successful SSH sign-ins"),
    ssh.signIns.length ? table(["When", "Account", "How", "From"], ssh.signIns.map((s) => [[when(s.at)], [s.user], [s.method === "publickey" ? "key" : s.method], [s.ip, "mono"]]))
      : h("p", { class: "muted" }, "None in the last 24 hours."),
    h("h3", {}, "Most failed SSH guesses"),
    table(["Address", "Failed"], ssh.topSources.map((p) => [[p.ip, "mono"], [p.count, "num"]]))));
  $("security").hidden = !cols.length;
  $("security").querySelector(".cols").replaceChildren(...cols);

  // Backups and errors
  $("backups").hidden = false;
  $("backups").querySelector("p").textContent = d.backups.latest
    ? `Newest: ${d.backups.latest.name} (${d.backups.latest.kb} KB), made ${when(d.backups.latest.at)}. ${d.backups.count} kept; a new one is made every night at 2:00 AM.` +
      (backupFailed ? ` The last run failed: ${d.backups.lastLog}` : "")
    : "No backups yet.";
  $("errors").hidden = false;
  $("errors").querySelector("pre").textContent = d.appErrors.length ? d.appErrors.join("\n") : "No errors recorded.";
}

async function load() {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    render(await res.json());
  } catch {
    $("status").textContent = "Could not reach the server. Retrying in a minute.";
  }
}

function notice(text, bad) {
  const n = $("notice");
  n.hidden = false;
  n.className = bad ? "bad" : "";
  n.textContent = text;
}

$("refresh").addEventListener("click", load);
$("backup").addEventListener("click", async () => {
  const b = $("backup");
  b.disabled = true;
  b.textContent = "Backing up…";
  try {
    const res = await fetch("/api/backup", { method: "POST" });
    const body = await res.json();
    notice(body.message, !res.ok);
    load();
  } catch {
    notice("Could not reach the server.", true);
  } finally {
    b.disabled = false;
    b.textContent = "Back up now";
  }
});
load();
setInterval(() => { if (!document.hidden) load(); }, 60_000);

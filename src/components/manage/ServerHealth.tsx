"use client";

import { useEffect, useState } from "react";
import { getServerHealth, runBackupNow, ServerHealth as Health } from "@/actions/server";
import { badge } from "@/lib/ui";
import {
  DataState,
  ManageShell,
  cardClass,
  cell,
  headCell,
  primaryButton,
  secondaryButton,
  useAction,
  useServerData,
} from "@/components/manage/shared";

type Level = "good" | "watch" | "bad";
const TONE: Record<Level, Parameters<typeof badge>[0]> = { good: "mint", watch: "butter", bad: "rose" };
const WORD: Record<Level, string> = { good: "OK", watch: "Check", bad: "Problem" };

/** "11 Dec, 2:00 AM" in Myanmar time */
function when(iso: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Yangon",
  }).format(new Date(iso));
}

function ago(iso: string) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function Tile({ label, value, note, level }: { label: string; value: string; note?: string; level: Level }) {
  return (
    <div className={`${cardClass} p-4`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-stone-600">{label}</span>
        <span className={badge(TONE[level])}>{WORD[level]}</span>
      </div>
      <div className="mt-2 text-xl font-bold text-stone-950 tabular-nums">{value}</div>
      {note && <div className="mt-1 text-xs text-stone-500">{note}</div>}
    </div>
  );
}

function tiles(h: Health) {
  const m = h.machine;
  const sitesDown = h.sites.filter((s) => s.status === null || s.status >= 500);
  const usedPct = m.disk ? Math.round(((m.disk.totalGb - m.disk.freeGb) / m.disk.totalGb) * 100) : null;
  const backupHours = h.backups.latest ? (Date.now() - new Date(h.backups.latest.at).getTime()) / 3600_000 : null;
  const failedBackup = Boolean(h.backups.lastLog?.includes("FAILED"));
  const warnings = h.visits.reduce((n, v) => n + (v.summary?.warnings.length ?? 0), 0);
  return [
    {
      label: "Websites",
      value: h.sites.length ? `${h.sites.length - sitesDown.length} of ${h.sites.length} up` : "Not set",
      note: h.sites.map((s) => `${s.name}: ${s.status ?? "no answer"}${s.ms !== null ? `, ${s.ms} ms` : ""}`).join(" · "),
      level: (sitesDown.length ? "bad" : h.sites.length ? "good" : "watch") as Level,
    },
    {
      label: "Unusual visits (24 h)",
      value: warnings ? `${warnings} warning${warnings === 1 ? "" : "s"}` : "None",
      note: "Floods, scanners, one visitor doing too much",
      level: (warnings ? "watch" : "good") as Level,
    },
    {
      label: "Last backup",
      value: h.backups.latest ? ago(h.backups.latest.at) : "None yet",
      note: h.backups.folderFound ? `${h.backups.count} kept` : "Backup folder not found",
      level: (failedBackup || backupHours === null || backupHours > 50 ? "bad" : backupHours > 26 ? "watch" : "good") as Level,
    },
    {
      label: "Disk",
      value: usedPct === null ? "Unknown" : `${usedPct}% used`,
      note: m.disk ? `${m.disk.freeGb} GB free of ${m.disk.totalGb} GB` : undefined,
      level: (usedPct === null ? "watch" : usedPct >= 90 ? "bad" : usedPct >= 80 ? "watch" : "good") as Level,
    },
    {
      label: "Memory",
      value: `${m.memory.availableMb} MB free`,
      note: `of ${m.memory.totalMb} MB`,
      level: (m.memory.availableMb < 100 ? "bad" : m.memory.availableMb < 200 ? "watch" : "good") as Level,
    },
    {
      label: "Load",
      value: m.load[0].toFixed(2),
      note: `last 1, 5, 15 min: ${m.load.join(", ")} · ${m.cpus} CPU`,
      level: (m.load[1] > m.cpus * 2 ? "bad" : m.load[1] > m.cpus ? "watch" : "good") as Level,
    },
    {
      label: "Updates",
      value: m.restartNeeded ? "Restart needed" : m.updates ?? "Up to date",
      note: `Up since ${when(m.upSince)} · Linux ${m.kernel}`,
      level: (m.restartNeeded ? "watch" : "good") as Level,
    },
  ];
}

export default function ServerHealth() {
  const health = useServerData(getServerHealth);
  const { busy, notice, run } = useAction(health.reload);
  const [openVisitors, setOpenVisitors] = useState<string | null>(null);

  // Fresh numbers every minute while the page is open and visible.
  const { reload } = health;
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, 60_000);
    return () => clearInterval(timer);
  }, [reload]);

  const h = health.data;

  return (
    <ManageShell
      title="Server health"
      description="The server and both websites at a glance. It only looks: restarts and clean-ups stay on the server (see the server guide)."
      notice={notice}
    >
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={health.reload} className={secondaryButton}>
          Refresh
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => run(runBackupNow, (res) => res.message ?? "Backup saved.")}
          className={primaryButton}
        >
          {busy ? "Backing up..." : "Back up now"}
        </button>
        {h && <span className="text-sm text-stone-500">Checked {when(h.checkedAt)} · refreshes every minute</span>}
      </div>

      <DataState
        loading={health.loading && !h}
        error={health.error}
        empty={false}
        emptyText=""
        onRetry={health.reload}
      />

      {h && (
        <>
          <section aria-label="Summary" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {tiles(h).map((t) => (
              <Tile key={t.label} {...t} />
            ))}
          </section>

          {h.visits.map(({ site, summary, note }) => (
            <section key={site} data-animate="rise" className={`${cardClass} space-y-4 p-5`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold text-stone-950">Visits: {site}</h2>
                {summary && (
                  <span className="text-sm text-stone-600 tabular-nums">
                    {summary.lastHour} requests in the last hour · {summary.lastDay} in 24 h from {summary.visitors} addresses
                  </span>
                )}
              </div>
              {note && <p className="text-sm text-stone-600">{note}</p>}
              {summary && (
                <>
                  {summary.warnings.length > 0 ? (
                    <ul role="alert" className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                      {summary.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-emerald-800">Nothing unusual in the last 24 hours.</p>
                  )}
                  <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                    {[
                      ["Answered", summary.statuses.ok],
                      ["Redirected", summary.statuses.redirect],
                      ["Refused or not found", summary.statuses.refused],
                      ["Server errors", summary.statuses.serverError],
                    ].map(([label, n]) => (
                      <div key={label} className="rounded-xl bg-stone-50 p-3">
                        <dt className="text-stone-600">{label}</dt>
                        <dd className="text-lg font-semibold text-stone-950 tabular-nums">{n}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="text-sm text-stone-600">
                    Busiest minute:{" "}
                    {summary.busiestMinute
                      ? `${summary.busiestMinute.requests} requests at ${when(summary.busiestMinute.at)}`
                      : "no visits yet"}
                    {summary.slowMs !== null && ` · slowest answers in the last hour: about ${summary.slowMs} ms`}
                  </p>
                  <button
                    type="button"
                    onClick={() => setOpenVisitors(openVisitors === site ? null : site)}
                    className="text-sm font-semibold text-stone-800 underline underline-offset-2 cursor-pointer"
                    aria-expanded={openVisitors === site}
                  >
                    {openVisitors === site ? "Hide busiest visitors and pages" : "Show busiest visitors and pages"}
                  </button>
                  {openVisitors === site && (
                    <div className="grid gap-4 lg:grid-cols-2">
                      <table className="w-full text-sm">
                        <thead className="border-b border-line text-stone-700">
                          <tr>
                            <th className={headCell}>Visitor address</th>
                            <th className={headCell}>Requests</th>
                            <th className={headCell}>Not found</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200">
                          {summary.topVisitors.map((v) => (
                            <tr key={v.ip}>
                              <td className={`${cell} font-mono`}>{v.ip}</td>
                              <td className={`${cell} tabular-nums`}>
                                {v.requests} ({Math.round(v.share * 100)}%)
                              </td>
                              <td className={`${cell} tabular-nums`}>{v.notFound}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <table className="w-full text-sm">
                        <thead className="border-b border-line text-stone-700">
                          <tr>
                            <th className={headCell}>Page</th>
                            <th className={headCell}>Requests</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200">
                          {summary.topPages.map((p) => (
                            <tr key={p.path}>
                              <td className={`${cell} font-mono break-all`}>{p.path}</td>
                              <td className={`${cell} tabular-nums`}>{p.requests}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </section>
          ))}

          <section className={`${cardClass} space-y-2 p-5`}>
            <h2 className="text-lg font-semibold text-stone-950">Backups</h2>
            {h.backups.latest ? (
              <p className="text-sm text-stone-700">
                Newest: <span className="font-mono">{h.backups.latest.name}</span> ({h.backups.latest.kb} KB), made{" "}
                {when(h.backups.latest.at)}. {h.backups.count} kept; a new one is made every night at 2:00 AM.
              </p>
            ) : (
              <p className="text-sm text-stone-700">No backups yet. Click Back up now to make the first one.</p>
            )}
            {h.backups.lastLog?.includes("FAILED") && (
              <p role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900">
                The last backup failed: {h.backups.lastLog}
              </p>
            )}
          </section>

          <section className={`${cardClass} space-y-2 p-5`}>
            <h2 className="text-lg font-semibold text-stone-950">Recent app errors</h2>
            {h.appErrors.length ? (
              <pre className="max-h-72 overflow-auto rounded-xl bg-stone-50 p-3 text-xs text-stone-800 whitespace-pre-wrap break-words">
                {h.appErrors.join("\n")}
              </pre>
            ) : (
              <p className="text-sm text-emerald-800">No errors recorded.</p>
            )}
          </section>
        </>
      )}
    </ManageShell>
  );
}

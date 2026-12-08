"use client";

import { useState } from "react";
import { HistoryEntry, getClassHistory, undoClassChange } from "@/actions/history";
import { formatDate } from "@/lib/format";
import { formatClock } from "@/lib/day-timeline";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";
import { confirmAction } from "@/components/ConfirmDialog";
import { badge } from "@/lib/ui";
import {
  DataState,
  cardClass,
  secondaryButton,
  useServerData,
} from "@/components/manage/shared";

const TONE: Record<string, Parameters<typeof badge>[0]> = {
  Added: "mint",
  Edited: "sky",
  Cancelled: "rose",
  Deleted: "rose",
  "Skipped a date": "butter",
  "Brought a date back": "lilac",
  "Brought back": "mint",
  Reactivated: "mint",
};

/** "6 Dec 2026, 12:53 AM", in Yangon time like the rest of the app */
const when = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const [hour, minute] = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Yangon",
  })
    .format(date)
    .split(":")
    .map(Number);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Yangon" }).format(date);
  return `${formatDate(day)}, ${formatClock(hour * 60 + minute)}`;
};

/** Recent timetable changes, with undo. Shown on the Timetable page. */
export default function ClassHistory({
  onClose,
  onChanged,
}: {
  onClose: () => void;
  onChanged: () => void;
}) {
  const history = useServerData(getClassHistory);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const undo = async (entry: HistoryEntry) => {
    const yes = await confirmAction({
      title: "Undo this change?",
      text: `“${entry.what}” for ${entry.classTitle} will be put back the way it was.`,
      action: "Undo change",
    });
    if (!yes) return;
    setBusyId(entry.id);
    setMessage(null);
    try {
      const res = await undoClassChange(entry.id);
      setMessage(
        res.success
          ? { ok: true, text: `${entry.classTitle}: “${entry.what}” was undone.` }
          : { ok: false, text: res.error || "That change could not be undone." }
      );
      if (res.success) {
        notifyScheduleUpdated();
        onChanged();
      }
      // Either way, show the timetable as it is now.
      history.reload();
    } catch {
      setMessage({ ok: false, text: "Could not reach the server. Check your connection." });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section data-animate="rise" className={`${cardClass} space-y-4 p-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-stone-950">Timetable history</h2>
          <p className="mt-1 text-sm text-stone-600">
            The latest 150 changes to classes. Undo puts a class back the way it was; room and
            lecturer clashes are still checked.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={history.reload} className={secondaryButton}>
            Refresh
          </button>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Close
          </button>
        </div>
      </div>

      {message && (
        <p
          role={message.ok ? "status" : "alert"}
          className={`rounded-xl border px-3 py-2 text-sm ${
            message.ok
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-rose-300 bg-rose-50 text-rose-900"
          }`}
        >
          {message.text}
        </p>
      )}

      <ul className="divide-y divide-stone-200 rounded-2xl border border-line">
        {history.data?.map((entry) => (
          <li key={entry.id} data-animate="row" className="flex flex-wrap items-start justify-between gap-3 p-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={badge(TONE[entry.what] ?? "stone")}>{entry.what}</span>
                <span className="font-semibold text-stone-950 break-words">{entry.classTitle}</span>
              </div>
              {entry.classInfo && <p className="text-sm text-stone-600">{entry.classInfo}</p>}
              {entry.changes.length > 0 && (
                <ul className="text-sm text-stone-800">
                  {entry.changes.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-stone-500">
                {when(entry.when)} by {entry.who}
              </p>
            </div>
            <div className="text-right">
              {entry.undoneAt ? (
                <span className={badge("stone")}>
                  Undone {entry.undoneBy ? `by ${entry.undoneBy}` : ""}
                </span>
              ) : entry.canUndo ? (
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => undo(entry)}
                  className={secondaryButton}
                >
                  {busyId === entry.id ? "Undoing..." : "Undo"}
                </button>
              ) : (
                <span className="block max-w-52 text-xs text-stone-500">{entry.undoNote}</span>
              )}
            </div>
          </li>
        ))}
      </ul>
      <DataState
        loading={history.loading}
        error={history.error}
        empty={history.data?.length === 0}
        emptyText="No timetable changes yet."
        onRetry={history.reload}
      />
    </section>
  );
}

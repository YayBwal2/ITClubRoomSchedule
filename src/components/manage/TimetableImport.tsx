"use client";

import { useMemo, useRef, useState } from "react";
import { previewTimetableImport } from "@/actions/timetable-import";
import { createClassSchedule } from "@/actions/schedules";
import {
  ImportPreview,
  ImportRow,
  guessCampus,
  guessRoom,
  weekdayOf,
} from "@/lib/timetable-import";
import { formatDate, formatTimeRange } from "@/lib/format";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";
import { badge, pillTab } from "@/lib/ui";
import { Room } from "@/types/database";
import {
  Field,
  cardClass,
  cell,
  headCell,
  inputClass,
  primaryButton,
  secondaryButton,
} from "@/components/manage/shared";

type Filter = "ticked" | "check" | "all";
type Outcome = { ok: true } | { ok: false; error: string };

const NETWORK_ERROR = "Could not reach the server. Check your connection and try again.";
const roomKey = (row: Pick<ImportRow, "sheet" | "sheetRoom">) => `${row.sheet}|${row.sheetRoom}`;

/**
 * Read the college's room spreadsheet, let staff check every class it found,
 * then save the ticked ones one by one through the normal class checks.
 */
export default function TimetableImport({
  rooms,
  onClose,
  onSaved,
}: {
  rooms: Room[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const stopRef = useRef(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [campusOf, setCampusOf] = useState<Record<string, string>>({});
  const [roomOverride, setRoomOverride] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<Filter>("ticked");
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const campuses = useMemo(() => [...new Set(rooms.map((r) => r.campus))].sort(), [rooms]);
  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);

  const read = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError("Choose the room spreadsheet (.xlsx) first.");
      return;
    }
    setReading(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await previewTimetableImport(form);
      if (!res.data) {
        setError(res.error || "The spreadsheet could not be read.");
        return;
      }
      setPreview(res.data);
      setRows(res.data.rows);
      setCampusOf(Object.fromEntries(res.data.sheets.map((s) => [s, guessCampus(s, campuses)])));
      setRoomOverride({});
      setOutcomes({});
      setFilter("ticked");
    } catch {
      setError(NETWORK_ERROR);
    } finally {
      setReading(false);
    }
  };

  /** The app room a row will be saved in: chosen by hand, or guessed from its name. */
  const roomFor = (row: ImportRow): Room | undefined => {
    const key = roomKey(row);
    const chosen =
      roomOverride[key] ??
      guessRoom(row.sheetRoom, rooms.filter((r) => r.campus === campusOf[row.sheet]));
    return chosen ? roomById.get(chosen) : undefined;
  };

  const update = (id: string, change: Partial<ImportRow>) =>
    setRows((all) => all.map((r) => (r.id === id ? { ...r, ...change } : r)));

  const sheetRooms = preview
    ? preview.sheets.map((sheet) => ({
        sheet,
        names: [...new Set(rows.filter((r) => r.sheet === sheet).map((r) => r.sheetRoom))],
      }))
    : [];

  const ticked = rows.filter((r) => r.include && !outcomes[r.id]?.ok);
  const missingRoom = ticked.filter((r) => !roomFor(r)).length;
  const shown = rows.filter((r) =>
    filter === "ticked" ? r.include : filter === "check" ? r.warnings.length > 0 : true
  );

  const save = async () => {
    const queue = ticked.filter((r) => roomFor(r));
    if (queue.length === 0) return;
    stopRef.current = false;
    setProgress({ done: 0, total: queue.length });
    for (const [index, row] of queue.entries()) {
      if (stopRef.current) break;
      const room = roomFor(row) as Room;
      let outcome: Outcome;
      try {
        const res = await createClassSchedule({
          room_id: room.id,
          campus: room.campus,
          room_name: room.name,
          course_code: row.course_code,
          course_title: row.course_title,
          lecturer_name: row.lecturer_name,
          batch: row.batch,
          day_of_week: row.date ? weekdayOf(row.date) : row.day_of_week,
          date: row.date,
          start_date: row.date ? "" : row.start_date,
          end_date: row.date ? "" : row.end_date,
          start_time: row.start_time,
          end_time: row.end_time,
          replace_regular: false,
        });
        outcome = res.success ? { ok: true } : { ok: false, error: res.error || "Not saved." };
      } catch {
        outcome = { ok: false, error: NETWORK_ERROR };
      }
      setOutcomes((all) => ({ ...all, [row.id]: outcome }));
      setProgress({ done: index + 1, total: queue.length });
    }
    setProgress(null);
    notifyScheduleUpdated();
    onSaved();
  };

  const savedCount = Object.values(outcomes).filter((o) => o.ok).length;
  const failedCount = Object.values(outcomes).filter((o) => !o.ok).length;

  return (
    <section className={`${cardClass} space-y-5 p-5`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-stone-950">Import from the room spreadsheet</h2>
          <p className="mt-1 text-sm text-stone-600">
            Nothing is saved until you press Import. Each class then goes through the usual
            room and lecturer clash checks.
          </p>
        </div>
        <button type="button" onClick={onClose} className={secondaryButton}>
          Close
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Room spreadsheet (.xlsx)">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className={`${inputClass} !w-auto`}
          />
        </Field>
        <button type="button" onClick={read} disabled={reading || progress !== null} className={primaryButton}>
          {reading ? "Reading..." : preview ? "Read again" : "Read spreadsheet"}
        </button>
      </div>
      {error && (
        <p role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900">
          {error}
        </p>
      )}

      {preview && (
        <>
          {/* Rooms are matched once per sheet, not once per class */}
          <div className="space-y-3">
            <h3 className="text-base font-semibold text-stone-950">1. Match the rooms</h3>
            {sheetRooms.map(({ sheet, names }) => {
              const campusRooms = rooms.filter((r) => r.campus === campusOf[sheet]);
              return (
                <div key={sheet} className="rounded-2xl border border-line p-4">
                  <div className="flex flex-wrap items-end gap-3">
                    <p className="min-w-48 flex-1 text-sm font-semibold text-stone-900">{sheet}</p>
                    <Field label="Campus">
                      <select
                        className={`${inputClass} !w-auto`}
                        value={campusOf[sheet] ?? ""}
                        onChange={(e) => setCampusOf({ ...campusOf, [sheet]: e.target.value })}
                      >
                        <option value="">Choose a campus</option>
                        {campuses.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {names.map((name) => {
                      const key = `${sheet}|${name}`;
                      const value =
                        roomOverride[key] ?? guessRoom(name, campusRooms);
                      return (
                        <label key={key} className="block">
                          <span className="mb-1 block text-xs text-stone-600">“{name}” is</span>
                          <select
                            className={`${inputClass} ${value ? "" : "!border-rose-400"}`}
                            value={value}
                            onChange={(e) => setRoomOverride({ ...roomOverride, [key]: e.target.value })}
                          >
                            <option value="">Not in the app (skip these)</option>
                            {campusRooms.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            <p className="text-xs text-stone-500">
              A room that is not in the app yet can be added on the Rooms page, then read the file again.
            </p>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-stone-950">2. Check the classes</h3>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["ticked", `Ticked (${rows.filter((r) => r.include).length})`],
                    ["check", `Needs checking (${rows.filter((r) => r.warnings.length).length})`],
                    ["all", `All (${rows.length})`],
                  ] as [Filter, string][]
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={filter === value}
                    onClick={() => setFilter(value)}
                    className={`${pillTab(filter === value)} border border-line`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-sm text-stone-600">
              Finished classes, past dates and rows with unclear dates start unticked. Dates with no
              year use {preview.year}. Lecturers are set to TBA: change them later on this page.
            </p>

            <div className="overflow-x-auto rounded-2xl border border-line">
              <table className="stack-table w-full text-sm">
                <thead className="border-b border-line text-stone-700">
                  <tr>
                    <th className={`${headCell} w-10`}>
                      <span className="sr-only">Import</span>
                    </th>
                    <th className={headCell}>Class</th>
                    <th className={headCell}>Room</th>
                    <th className={headCell}>Day and time</th>
                    <th className={headCell}>Dates</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {shown.map((row) => {
                    const room = roomFor(row);
                    const outcome = outcomes[row.id];
                    const locked = outcome?.ok === true || progress !== null;
                    return (
                      <tr key={row.id} className={row.include ? "" : "bg-stone-50 text-stone-500"}>
                        <td className={cell}>
                          <input
                            type="checkbox"
                            className="h-5 w-5 accent-stone-900"
                            aria-label={`Import ${row.course_title}`}
                            checked={row.include}
                            disabled={locked}
                            onChange={(e) => update(row.id, { include: e.target.checked })}
                          />
                        </td>
                        <td data-label="Class" className={`${cell} min-w-64`}>
                          <input
                            className={inputClass}
                            value={row.course_title}
                            maxLength={120}
                            disabled={locked}
                            onChange={(e) => update(row.id, { course_title: e.target.value })}
                            aria-label="Class name"
                          />
                          <p className="mt-1 text-xs text-stone-500">
                            {row.course_code} · {row.batch} · cell {row.cell} · times from{" "}
                            {row.timeFrom === "text" ? "the text" : "the columns"}
                          </p>
                          {row.warnings.length > 0 && (
                            <ul className="mt-1 space-y-0.5 text-xs text-butter-ink">
                              {row.warnings.map((w) => (
                                <li key={w}>• {w}</li>
                              ))}
                            </ul>
                          )}
                          {outcome && (
                            <p className="mt-1">
                              <span className={badge(outcome.ok ? "mint" : "rose")}>
                                {outcome.ok ? "Saved" : outcome.error}
                              </span>
                            </p>
                          )}
                        </td>
                        <td data-label="Room" className={cell}>
                          {room ? (
                            <span className="text-stone-900">{room.name}</span>
                          ) : (
                            <span className="text-rose-700">No room matched</span>
                          )}
                          <span className="block text-xs text-stone-500">Sheet: {row.sheetRoom}</span>
                        </td>
                        <td data-label="Day and time" className={cell}>
                          <span className="block text-stone-900">
                            {row.date ? weekdayOf(row.date) : row.day_of_week}
                          </span>
                          <div className="mt-1 flex items-center gap-1">
                            <input
                              type="time"
                              className={`${inputClass} !w-auto`}
                              value={row.start_time}
                              disabled={locked}
                              aria-label="Starts"
                              onChange={(e) => update(row.id, { start_time: e.target.value })}
                            />
                            <input
                              type="time"
                              className={`${inputClass} !w-auto`}
                              value={row.end_time}
                              disabled={locked}
                              aria-label="Ends"
                              onChange={(e) => update(row.id, { end_time: e.target.value })}
                            />
                          </div>
                          <span className="mt-1 block text-xs text-stone-500">
                            {formatTimeRange(row.start_time, row.end_time)}
                          </span>
                        </td>
                        <td data-label="Dates" className={cell}>
                          {row.date ? (
                            <label className="block">
                              <span className="block text-xs text-stone-600">Only on</span>
                              <input
                                type="date"
                                className={`${inputClass} !w-auto`}
                                value={row.date}
                                disabled={locked}
                                onChange={(e) => update(row.id, { date: e.target.value })}
                              />
                            </label>
                          ) : (
                            <div className="space-y-1">
                              <label className="block">
                                <span className="block text-xs text-stone-600">Every week from</span>
                                <input
                                  type="date"
                                  className={`${inputClass} !w-auto`}
                                  value={row.start_date}
                                  disabled={locked}
                                  onChange={(e) => update(row.id, { start_date: e.target.value })}
                                />
                              </label>
                              <label className="block">
                                <span className="block text-xs text-stone-600">until</span>
                                <input
                                  type="date"
                                  className={`${inputClass} !w-auto`}
                                  value={row.end_date}
                                  disabled={locked}
                                  onChange={(e) => update(row.id, { end_date: e.target.value })}
                                />
                              </label>
                            </div>
                          )}
                          {(row.date || row.end_date) && (
                            <span className="mt-1 block text-xs text-stone-500">
                              {row.date
                                ? formatDate(row.date)
                                : `${row.start_date ? formatDate(row.start_date) : "?"} – ${row.end_date ? formatDate(row.end_date) : "no end"}`}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {shown.length === 0 && (
                <p className="px-4 py-8 text-center text-sm text-stone-600">Nothing here.</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            {progress ? (
              <>
                <p role="status" className="text-sm text-stone-800">
                  Saving {progress.done} of {progress.total}...
                </p>
                <button
                  type="button"
                  onClick={() => {
                    stopRef.current = true;
                  }}
                  className={secondaryButton}
                >
                  Stop
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={save}
                  disabled={ticked.length - missingRoom === 0}
                  className={primaryButton}
                >
                  Import {ticked.length - missingRoom} classes
                </button>
                {missingRoom > 0 && (
                  <p className="text-sm text-rose-700">
                    {missingRoom} ticked {missingRoom === 1 ? "class has" : "classes have"} no room and
                    will be skipped.
                  </p>
                )}
                {(savedCount > 0 || failedCount > 0) && (
                  <p role="status" className="text-sm text-stone-800">
                    {savedCount} saved
                    {failedCount > 0 && `, ${failedCount} not saved: see the red notes and fix or untick them`}.
                  </p>
                )}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

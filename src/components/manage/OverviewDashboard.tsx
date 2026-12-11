"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { TimetableSession, getOverview } from "@/actions/admin";
import { getTodayYangonDate } from "@/lib/firebase/collections";
import { formatDate, formatTimeRange } from "@/lib/format";
import {
  DataState,
  Field,
  ManageShell,
  cardClass,
  cell,
  headCell,
  inputClass,
  useServerData,
} from "@/components/manage/shared";
import { TONES, Tone, badge } from "@/lib/ui";

const SOURCE_LABELS: Record<TimetableSession["source"], string> = {
  class_schedule: "Class",
  approved_proposal: "Approved event",
  pending_proposal: "Pending request",
};

const SOURCE_TONES: Record<TimetableSession["source"], Tone> = {
  class_schedule: "lilac",
  approved_proposal: "peach",
  pending_proposal: "butter",
};

const subscribeNothing = () => () => {};

export default function OverviewDashboard() {
  // Today is only known in the browser; the server render leaves it empty.
  const today = useSyncExternalStore(subscribeNothing, getTodayYangonDate, () => "");
  const [pickedDate, setPickedDate] = useState("");
  const [campus, setCampus] = useState("");
  const date = pickedDate || today;

  const loadOverview = useCallback(
    () => (date ? getOverview(date) : new Promise<never>(() => {})),
    [date]
  );
  const overview = useServerData(loadOverview);
  const pending = overview.data?.pending;

  const campuses = [...new Set(overview.data?.sessions.map((s) => s.campus) ?? [])].sort();
  const sessions = overview.data?.sessions.filter((s) => !campus || s.campus === campus);
  // One section per campus, each in time order.
  const sessionGroups = [...new Set(sessions?.map((s) => s.campus) ?? [])]
    .sort()
    .map((name) => ({
      name,
      list: (sessions ?? [])
        .filter((s) => s.campus === name)
        .sort(
          (a, b) =>
            a.start_minutes - b.start_minutes ||
            a.room_name.localeCompare(b.room_name, undefined, { numeric: true })
        ),
    }));

  return (
    <ManageShell
      title="Overview"
      description="Room use for a chosen day, and requests waiting for review."
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Date">
          <input
            type="date"
            className={inputClass}
            value={date}
            onChange={(e) => setPickedDate(e.target.value)}
          />
        </Field>
        <Field label="Campus">
          <select className={inputClass} value={campus} onChange={(e) => setCampus(e.target.value)}>
            <option value="">All campuses</option>
            {campuses.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </Field>
        <ul className="flex flex-wrap gap-2 pb-1">
          {(Object.keys(SOURCE_LABELS) as TimetableSession["source"][]).map(
            (source) => (
              <li key={source} data-animate="rise" className={`rounded-2xl px-4 py-2 ${TONES[SOURCE_TONES[source]]}`}>
                <span className="mr-2 text-xl font-semibold tabular-nums">
                  {sessions ? sessions.filter((x) => x.source === source).length : "–"}
                </span>
                <span className="text-sm">{SOURCE_LABELS[source]}</span>
              </li>
            )
          )}
        </ul>
      </div>

      <section className={`${cardClass} overflow-x-auto`}>
        <h2 className="px-4 pt-3 pb-2 text-base font-bold text-stone-950">Day timetable</h2>
        <table className="stack-table w-full text-sm">
          <thead className="border-y border-line text-stone-700">
            <tr>
              <th className={headCell}>Time</th>
              <th className={headCell}>Room</th>
              <th className={headCell}>Session</th>
              <th className={headCell}>Type</th>
            </tr>
          </thead>
          {sessionGroups.map(({ name, list }) => (
            <tbody key={name} className="divide-y divide-stone-200">
              {!campus && (
                <tr className="bg-stone-50">
                  <th colSpan={4} scope="colgroup" className="px-4 py-2 text-left text-sm font-semibold text-stone-950">
                    {name}
                    <span className="ml-2 font-normal text-stone-500">
                      {list.length} {list.length === 1 ? "booking" : "bookings"}
                    </span>
                  </th>
                </tr>
              )}
              {list.map((s) => (
                <tr key={`${s.source}-${s.id}`} data-animate="row">
                  <td data-label="Time" className={`${cell} whitespace-nowrap`}>
                    {formatTimeRange(s.start_time, s.end_time)}
                  </td>
                  <td data-label="Room" className={cell}>
                    {s.room_name}
                  </td>
                  <td data-label="Session" className={cell}>
                    <div className="font-semibold text-stone-950">{s.title}</div>
                    <div className="text-sm text-stone-600">{s.subtitle}</div>
                  </td>
                  <td data-label="Type" className={cell}>
                    <span className={badge(SOURCE_TONES[s.source])}>{SOURCE_LABELS[s.source]}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        <DataState
          loading={overview.loading}
          error={overview.error}
          empty={sessions?.length === 0}
          emptyText="Nothing is booked on this date."
          onRetry={overview.reload}
        />
      </section>

      <section className={`${cardClass} overflow-x-auto`}>
        <h2 className="px-4 pt-3 pb-2 text-base font-bold text-stone-950">Waiting for review</h2>
        <ul className="divide-y divide-stone-200 text-sm">
          {pending?.map((p) => (
            <li key={p.id} data-animate="row" className="px-4 py-3">
              <span className="font-semibold text-stone-900">{p.title}</span> · {p.club_name}
              <div className="text-stone-500">
                {formatDate(p.activity_date)}, {formatTimeRange(p.start_time, p.end_time)} · {p.room_name}, {p.campus} ·{" "}
                {p.expected_attendees} attendees
              </div>
            </li>
          ))}
        </ul>
        <DataState
          loading={overview.loading}
          error={overview.error}
          empty={pending?.length === 0}
          emptyText="No requests are waiting."
          onRetry={overview.reload}
        />
      </section>
    </ManageShell>
  );
}

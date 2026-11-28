"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { TimetableSession, getPendingProposals, getTimetableForDate } from "@/actions/admin";
import { getTodayYangonDate } from "@/lib/firebase/collections";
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

const SOURCE_LABELS: Record<TimetableSession["source"], string> = {
  class_schedule: "Class",
  approved_proposal: "Approved event",
  pending_proposal: "Pending request",
};

const subscribeNothing = () => () => {};

export default function OverviewDashboard() {
  // Today is only known in the browser; the server render leaves it empty.
  const today = useSyncExternalStore(subscribeNothing, getTodayYangonDate, () => "");
  const [pickedDate, setPickedDate] = useState("");
  const [campus, setCampus] = useState("");
  const date = pickedDate || today;

  const loadTimetable = useCallback(
    () =>
      date
        ? getTimetableForDate({ date })
        : new Promise<never>(() => {}),
    [date]
  );
  const timetable = useServerData(loadTimetable);
  const pending = useServerData(getPendingProposals);

  const campuses = [...new Set(timetable.data?.map((s) => s.campus) ?? [])].sort();
  const sessions = timetable.data?.filter((s) => !campus || s.campus === campus);

  return (
    <ManageShell
      title="Operations Overview"
      description="Room use for a chosen day, and requests waiting for review."
    >
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {(Object.keys(SOURCE_LABELS) as TimetableSession["source"][]).map((source) => (
          <div key={source} className={`${cardClass} p-4`}>
            <span className="text-[11px] font-black text-slate-400 uppercase block">
              {SOURCE_LABELS[source]}
            </span>
            <span className="text-xl font-black text-slate-900">
              {sessions ? sessions.filter((s) => s.source === source).length : "–"}
            </span>
          </div>
        ))}
        <div className={`${cardClass} p-4`}>
          <span className="text-[11px] font-black text-slate-400 uppercase block">
            All pending requests
          </span>
          <span className="text-xl font-black text-slate-900">
            {pending.data?.length ?? "–"}
          </span>
        </div>
      </div>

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
      </div>

      <section className={`${cardClass} overflow-x-auto`}>
        <h2 className="px-4 pt-4 pb-2 font-black text-slate-900">Day timetable</h2>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 uppercase">
            <tr>
              <th className={headCell}>Time</th>
              <th className={headCell}>Room</th>
              <th className={headCell}>Session</th>
              <th className={headCell}>Type</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sessions?.map((s) => (
              <tr key={`${s.source}-${s.id}`}>
                <td className={cell}>
                  {s.start_time} - {s.end_time}
                </td>
                <td className={cell}>
                  {s.room_name}
                  <div className="text-slate-400">{s.campus}</div>
                </td>
                <td className={cell}>
                  <div className="font-black text-slate-900">{s.title}</div>
                  {s.subtitle}
                </td>
                <td className={`${cell} font-bold`}>{SOURCE_LABELS[s.source]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <DataState
          loading={timetable.loading}
          error={timetable.error}
          empty={sessions?.length === 0}
          emptyText="Nothing is booked on this date."
          onRetry={timetable.reload}
        />
      </section>

      <section className={`${cardClass} overflow-x-auto`}>
        <h2 className="px-4 pt-4 pb-2 font-black text-slate-900">Waiting for review</h2>
        <ul className="divide-y divide-slate-100 text-xs">
          {pending.data?.map((p) => (
            <li key={p.id} className="px-4 py-3">
              <span className="font-black text-slate-900">{p.title}</span> • {p.club_name}
              <div className="text-slate-500">
                {p.activity_date}, {p.start_time} - {p.end_time} • {p.room_name}, {p.campus} •{" "}
                {p.expected_attendees} attendees
              </div>
            </li>
          ))}
        </ul>
        <DataState
          loading={pending.loading}
          error={pending.error}
          empty={pending.data?.length === 0}
          emptyText="No requests are waiting."
          onRetry={pending.reload}
        />
      </section>
    </ManageShell>
  );
}

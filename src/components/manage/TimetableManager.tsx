"use client";

import { useState } from "react";
import { cancelClassSchedule, deleteClassSchedule, getClassScheduleDirectory } from "@/actions/admin";
import { getRoomDirectory } from "@/actions/rooms";
import { createClassSchedule, updateClassSchedule } from "@/actions/schedules";
import { getDayOfWeekFromDate, parseTimeToMinutes } from "@/lib/firebase/collections";
import { ClassSchedule, DayOfWeek } from "@/types/database";
import {
  DataState,
  Field,
  ManageShell,
  cardClass,
  cell,
  headCell,
  inputClass,
  primaryButton,
  secondaryButton,
  useAction,
  useCurrentUser,
  useServerData,
} from "@/components/manage/shared";

const DAYS: DayOfWeek[] = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const EMPTY_FORM = {
  room_id: "",
  course_code: "",
  course_title: "",
  lecturer_name: "",
  batch: "",
  day_of_week: "Monday" as DayOfWeek,
  date: "",
  start_time: "09:00",
  end_time: "11:00",
};

const TEXT_INPUTS = [
  { key: "course_code", label: "Course code" },
  { key: "course_title", label: "Course title" },
  { key: "lecturer_name", label: "Lecturer" },
  { key: "batch", label: "Batch" },
] as const;

/** Convert a saved time such as "02:30 PM" to the "14:30" a time input needs. */
function toTimeInput(value: string): string {
  const minutes = parseTimeToMinutes(value);
  if (minutes < 0) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export default function TimetableManager() {
  const classes = useServerData(getClassScheduleDirectory);
  const rooms = useServerData(getRoomDirectory);
  const { isAdmin } = useCurrentUser();
  const { busy, notice, run } = useAction(classes.reload);
  const [form, setForm] = useState(EMPTY_FORM);
  // null: form closed. "new": creating. Otherwise the class being edited.
  const [editing, setEditing] = useState<ClassSchedule | "new" | null>(null);
  const [campus, setCampus] = useState("");

  const campuses = [...new Set(classes.data?.map((c) => c.campus) ?? [])].sort();
  const visible = classes.data?.filter((c) => !campus || c.campus === campus);

  const openForm = (target: ClassSchedule | "new") => {
    setEditing(target);
    setForm(
      target === "new"
        ? EMPTY_FORM
        : {
            room_id: target.room_id,
            course_code: target.course_code,
            course_title: target.course_title,
            lecturer_name: target.lecturer_name,
            batch: target.batch,
            day_of_week: target.day_of_week,
            date: target.date ?? "",
            start_time: toTimeInput(target.start_time),
            end_time: toTimeInput(target.end_time),
          }
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const room = rooms.data?.find((r) => r.id === form.room_id);
    const { date, ...rest } = form;
    // A one-off class takes its weekday from the date.
    const fields = {
      ...rest,
      day_of_week: (date && getDayOfWeekFromDate(date)) || form.day_of_week,
    };

    const saved =
      editing === "new"
        ? await run(
            () =>
              createClassSchedule({
                ...fields,
                ...(date ? { date } : {}),
                campus: room?.campus ?? "",
                room_name: room?.name ?? "",
              }),
            () => `${fields.course_title} was added.`
          )
        : await run(
            () => updateClassSchedule(editing.id, { ...fields, date }),
            () => `${fields.course_title} was updated.`
          );
    if (saved) setEditing(null);
  };

  const handleCancel = (item: ClassSchedule) => {
    if (!window.confirm(`Cancel ${item.course_title} (${item.batch})? Its room slot becomes free.`)) return;
    void run(
      () => cancelClassSchedule(item.id),
      () => `${item.course_title} was cancelled.`
    );
  };

  const handleDelete = (item: ClassSchedule) => {
    if (!window.confirm(`Permanently delete the cancelled class ${item.course_title} (${item.batch})?`)) return;
    void run(
      () => deleteClassSchedule(item.id),
      () => `${item.course_title} was deleted.`
    );
  };

  return (
    <ManageShell
      title="Class Timetable"
      description="Weekly and one-off classes, including cancelled entries."
      notice={notice}
    >
      <div className="flex flex-wrap items-center gap-3">
        {isAdmin && !editing && (
          <button type="button" onClick={() => openForm("new")} className={primaryButton}>
            Add Class
          </button>
        )}
        <select
          aria-label="Filter by campus"
          className={`${inputClass} !w-auto`}
          value={campus}
          onChange={(e) => setCampus(e.target.value)}
        >
          <option value="">All campuses</option>
          {campuses.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </div>

      {isAdmin && editing && (
        <form onSubmit={handleSubmit} className={`${cardClass} p-5 space-y-4`}>
          <h2 className="font-black text-slate-900">
            {editing === "new" ? "New class" : `Edit ${editing.course_title}`}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Room">
              <select
                required
                className={inputClass}
                value={form.room_id}
                onChange={(e) => setForm({ ...form, room_id: e.target.value })}
              >
                <option value="">{rooms.error ?? "Select a room"}</option>
                {rooms.data?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.campus}: {r.name}
                    {r.status === "maintenance" ? " (maintenance)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            {TEXT_INPUTS.map(({ key, label }) => (
              <Field key={key} label={label}>
                <input
                  required
                  maxLength={120}
                  className={inputClass}
                  value={form[key]}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                />
              </Field>
            ))}
            <Field label="One-off date (leave empty if weekly)">
              <input
                type="date"
                className={inputClass}
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            </Field>
            <Field label="Day of week">
              <select
                className={inputClass}
                disabled={Boolean(form.date)}
                value={(form.date && getDayOfWeekFromDate(form.date)) || form.day_of_week}
                onChange={(e) => setForm({ ...form, day_of_week: e.target.value as DayOfWeek })}
              >
                {DAYS.map((day) => (
                  <option key={day}>{day}</option>
                ))}
              </select>
            </Field>
            <Field label="Starts">
              <input
                required
                type="time"
                className={inputClass}
                value={form.start_time}
                onChange={(e) => setForm({ ...form, start_time: e.target.value })}
              />
            </Field>
            <Field label="Ends">
              <input
                required
                type="time"
                className={inputClass}
                value={form.end_time}
                onChange={(e) => setForm({ ...form, end_time: e.target.value })}
              />
            </Field>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? "Saving..." : "Save Class"}
            </button>
            <button type="button" onClick={() => setEditing(null)} className={secondaryButton}>
              Close
            </button>
          </div>
        </form>
      )}

      <div className={`${cardClass} overflow-x-auto`}>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 uppercase">
            <tr>
              <th className={headCell}>Class</th>
              <th className={headCell}>When</th>
              <th className={headCell}>Room</th>
              <th className={headCell}>Status</th>
              {isAdmin && <th className={headCell}>Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible?.map((item) => {
              const cancelled = item.status === "cancelled";
              return (
                <tr key={item.id} className={cancelled ? "text-slate-400" : ""}>
                  <td className={cell}>
                    <div className="font-black">{item.course_title}</div>
                    {item.course_code} • {item.batch} • {item.lecturer_name}
                  </td>
                  <td className={cell}>
                    {item.date ? `${item.date} (${item.day_of_week})` : `Every ${item.day_of_week}`}
                    <div>
                      {item.start_time} - {item.end_time}
                    </div>
                  </td>
                  <td className={cell}>
                    {item.room_name}
                    <div>{item.campus}</div>
                  </td>
                  <td className={`${cell} font-black`}>{cancelled ? "Cancelled" : "Active"}</td>
                  {isAdmin && (
                    <td className={cell}>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" disabled={busy} onClick={() => openForm(item)} className={secondaryButton}>
                          Edit
                        </button>
                        {cancelled ? (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () => updateClassSchedule(item.id, { status: "active" }),
                                  () => `${item.course_title} was reactivated.`
                                )
                              }
                              className={secondaryButton}
                            >
                              Reactivate
                            </button>
                            <button type="button" disabled={busy} onClick={() => handleDelete(item)} className={secondaryButton}>
                              Delete
                            </button>
                          </>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => handleCancel(item)} className={secondaryButton}>
                            Cancel Class
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        <DataState
          loading={classes.loading}
          error={classes.error}
          empty={visible?.length === 0}
          emptyText="No classes found."
          onRetry={classes.reload}
        />
      </div>
    </ManageShell>
  );
}

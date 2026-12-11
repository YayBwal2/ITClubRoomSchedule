"use client";

import { formatTimeRange } from "@/lib/format";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  cancelClassSchedule,
  deleteClassSchedule,
  getClassScheduleDirectory,
  restoreClassDate,
  skipClassDate,
} from "@/actions/admin";
import { getRoomDirectory } from "@/actions/rooms";
import { createClassSchedule, updateClassSchedule } from "@/actions/schedules";
import {
  getDayOfWeekFromDate,
  getTodayYangonDate,
  parseTimeToMinutes,
} from "@/lib/firebase/collections";
import { addDays, findClassClash, occursOn } from "@/lib/class-dates";
import { CLASS_PERIODS, lecturerKey } from "@/lib/class-periods";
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
  smallButton,
  useAction,
  useCurrentUser,
  useServerData,
} from "@/components/manage/shared";
import { confirmAction } from "@/components/ConfirmDialog";
import { badge } from "@/lib/ui";
import TimetableImport from "@/components/manage/TimetableImport";
import ClassHistory from "@/components/manage/ClassHistory";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";
import { pillTab } from "@/lib/ui";
import { shortClassName } from "@/lib/class-names";
import { formatDate } from "@/lib/format";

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
  start_date: "",
  end_date: "",
  replace_regular: false,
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

const subscribeNothing = () => () => {};

/** "14:30" from minutes after midnight, or "" when out of range. */
function minutesToTimeInput(value: string | null): string {
  const minutes = Number(value);
  if (value === null || !Number.isInteger(minutes) || minutes < 0 || minutes >= 24 * 60) {
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** The next date this weekly class would meet, as a starting suggestion. */
function nextMeeting(item: ClassSchedule, today: string): string {
  let date = item.start_date && item.start_date > today ? item.start_date : today;
  for (let i = 0; i < 400; i += 1) {
    if (item.end_date && date > item.end_date) return "";
    if (
      getDayOfWeekFromDate(date) === item.day_of_week &&
      !item.skipped_dates?.includes(date)
    ) {
      return date;
    }
    date = addDays(date, 1);
  }
  return "";
}

export default function TimetableManager() {
  const classes = useServerData(getClassScheduleDirectory);
  const rooms = useServerData(getRoomDirectory);
  const { isAdmin, canEditTimetable: canEdit } = useCurrentUser();
  // Bumped after every change on this page, so an open History panel shows it.
  const [historyVersion, setHistoryVersion] = useState(0);
  const { busy, notice, run } = useAction(() => {
    classes.reload();
    setHistoryVersion((v) => v + 1);
  });
  const [form, setForm] = useState(EMPTY_FORM);
  // null: form closed. "new": creating. Otherwise the class being edited.
  const [editing, setEditing] = useState<ClassSchedule | "new" | null>(null);
  const [campus, setCampus] = useState("");
  const [importing, setImporting] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [search, setSearch] = useState("");
  // Finished and cancelled classes are hidden unless asked for.
  const [show, setShow] = useState<"current" | "finished" | "cancelled" | "all">("current");
  // Show only active classes with no lecturer yet (TBA), to fill them in.
  const [needsLecturer, setNeedsLecturer] = useState(false);
  const [lecturerDraft, setLecturerDraft] = useState<Record<string, string>>({});
  // The weekly class whose "skip a date" box is open.
  const [skipping, setSkipping] = useState<{ id: string; date: string } | null>(
    null
  );
  // Today is only known in the browser; the server render leaves it empty.
  const today = useSyncExternalStore(subscribeNothing, getTodayYangonDate, () => "");

  // Names already in use, offered while typing so one person is spelt one way.
  const lecturers = [
    ...new Set(classes.data?.map((c) => c.lecturer_name.trim()) ?? []),
  ].sort();
  const realLecturers = lecturers.filter((name) => lecturerKey(name));
  // Active classes still running (not finished or past) with no lecturer.
  const missingLecturer = (c: ClassSchedule) =>
    c.status !== "cancelled" &&
    !lecturerKey(c.lecturer_name) &&
    !(today && (c.date || c.end_date || today) < today);
  const tbaCount =
    classes.data?.filter((c) => (!campus || c.campus === campus) && missingLecturer(c)).length ?? 0;
  // The outcome of saving a lecturer, shown on that row.
  const [lecturerNote, setLecturerNote] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const [savingLecturer, setSavingLecturer] = useState<string | null>(null);

  const saveLecturer = async (item: ClassSchedule) => {
    const name = (lecturerDraft[item.id] ?? "").trim();
    if (!name) return;
    setSavingLecturer(item.id);
    setLecturerNote(null);
    try {
      const res = await updateClassSchedule(item.id, { lecturer_name: name });
      if (!res.success) {
        setLecturerNote({ id: item.id, ok: false, text: res.error || "The lecturer could not be saved." });
        return;
      }
      setLecturerNote({ id: item.id, ok: true, text: `${name} now teaches ${item.course_title}.` });
      setLecturerDraft((all) => {
        const rest = { ...all };
        delete rest[item.id];
        return rest;
      });
      notifyScheduleUpdated();
      classes.reload();
      setHistoryVersion((v) => v + 1);
    } catch {
      setLecturerNote({ id: item.id, ok: false, text: "Could not reach the server. Check your connection." });
    } finally {
      setSavingLecturer(null);
    }
  };

  /** What already uses a period, for the room, day and teacher in the form. */
  const periodStatus = (start: string, end: string): string => {
    const teacher = lecturerKey(form.lecturer_name);
    if (!today || !classes.data || (!form.room_id && !teacher)) return "";
    const slot = {
      id: editing && editing !== "new" ? editing.id : undefined,
      date: form.date || undefined,
      day: (form.date && getDayOfWeekFromDate(form.date)) || form.day_of_week,
      start_date: form.start_date || undefined,
      end_date: form.end_date || undefined,
      skipped_dates:
        !form.date && editing && editing !== "new" ? editing.skipped_dates : [],
      startMinutes: parseTimeToMinutes(start),
      endMinutes: parseTimeToMinutes(end),
    };
    // A replacement takes over the weekly class in its room, so ignore that one.
    const replaces =
      form.date && form.replace_regular
        ? classes.data
            .filter(
              (c) => !c.date && c.room_id === form.room_id && occursOn(c, form.date)
            )
            .map((c) => c.id)
        : [];
    const taken = (matches: (c: ClassSchedule) => boolean) =>
      Boolean(
        findClassClash({ ...slot, replaces }, classes.data!, today, matches)
      );
    const room = Boolean(form.room_id) && taken((c) => c.room_id === form.room_id);
    const busyTeacher =
      Boolean(teacher) && taken((c) => lecturerKey(c.lecturer_name) === teacher);
    if (room && busyTeacher) return "Room and lecturer busy";
    if (room) return "Room taken";
    if (busyTeacher) return "Lecturer busy";
    return "No class clash";
  };

  // Campuses come from the rooms too, so a new campus shows before its first class.
  const roomCampuses = [...new Set(rooms.data?.map((r) => r.campus) ?? [])].sort();
  const campuses = [
    ...new Set([...roomCampuses, ...(classes.data?.map((c) => c.campus) ?? [])]),
  ].sort();
  const stateOf = (c: ClassSchedule) =>
    c.status === "cancelled"
      ? "cancelled"
      : today && (c.date || c.end_date || today) < today
        ? "finished"
        : today && c.start_date && c.start_date > today
          ? "not started"
          : "active";
  const weekdayOf = (c: ClassSchedule) => (c.date && getDayOfWeekFromDate(c.date)) || c.day_of_week;
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = classes.data
    ?.filter((c) => {
      if (campus && c.campus !== campus) return false;
      if (needsLecturer && !missingLecturer(c)) return false;
      const state = stateOf(c);
      if (!needsLecturer && show === "current" && (state === "cancelled" || state === "finished")) return false;
      if (!needsLecturer && show === "finished" && state !== "finished") return false;
      if (!needsLecturer && show === "cancelled" && state !== "cancelled") return false;
      const haystack = [c.course_title, c.course_code, c.batch, c.lecturer_name, c.room_name, c.campus]
        .join(" ")
        .toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort(
      (a, b) =>
        DAYS.indexOf(weekdayOf(a)) - DAYS.indexOf(weekdayOf(b)) ||
        parseTimeToMinutes(a.start_time) - parseTimeToMinutes(b.start_time) ||
        a.room_name.localeCompare(b.room_name)
    );
  const groups = DAYS.map((day) => ({
    day,
    items: visible?.filter((c) => weekdayOf(c) === day) ?? [],
  })).filter((group) => group.items.length > 0);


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
            start_date: target.start_date ?? "",
            end_date: target.end_date ?? "",
            replace_regular: Boolean(target.replaces_class_ids?.length),
            start_time: toTimeInput(target.start_time),
            end_time: toTimeInput(target.end_time),
          }
    );
  };

  // A free time picked on the room schedule opens a new class at that time:
  // weekly on that weekday, starting that day. Read once, then cleared.
  const linkRead = useRef(false);
  useEffect(() => {
    if (!canEdit || linkRead.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("add") !== "1") return;
    const date = params.get("date") ?? "";
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
    const day = validDate ? getDayOfWeekFromDate(validDate) : null;
    const prefill = {
      ...EMPTY_FORM,
      room_id: params.get("room") ?? "",
      day_of_week: day ?? EMPTY_FORM.day_of_week,
      start_date: validDate,
      start_time: minutesToTimeInput(params.get("start")) || EMPTY_FORM.start_time,
      end_time: minutesToTimeInput(params.get("end")) || EMPTY_FORM.end_time,
    };
    const timer = setTimeout(() => {
      linkRead.current = true;
      window.history.replaceState(null, "", window.location.pathname);
      setEditing("new");
      setForm(prefill);
    }, 0);
    return () => clearTimeout(timer);
  }, [canEdit]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const room = rooms.data?.find((r) => r.id === form.room_id);
    const { date, start_date, end_date, replace_regular, ...rest } = form;
    // A one-off class takes its weekday from the date and has no date range.
    const dates = date
      ? { date, start_date: "", end_date: "", replace_regular }
      : { date: "", start_date, end_date, replace_regular: false };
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
                ...dates,
                campus: room?.campus ?? "",
                room_name: room?.name ?? "",
              }),
            () => `${fields.course_title} was added.`
          )
        : await run(
            () => updateClassSchedule(editing.id, { ...fields, ...dates }),
            () => `${fields.course_title} was updated.`
          );
    if (saved) setEditing(null);
  };

  const handleSkip = async (item: ClassSchedule) => {
    if (!skipping?.date) return;
    const date = skipping.date;
    const saved = await run(
      () => skipClassDate(item.id, date),
      () => `${item.course_title} will not meet on ${date}.`
    );
    if (saved) setSkipping(null);
  };

  const handleCancel = async (item: ClassSchedule) => {
    const yes = await confirmAction({
      title: `Cancel ${shortClassName(item.course_title)}?`,
      text: `${item.room_name}, ${item.campus}, becomes free at that time. You can undo this in History.`,
      action: "Cancel class",
      keep: "Keep class",
      danger: true,
    });
    if (!yes) return;
    void run(
      () => cancelClassSchedule(item.id),
      () => `${item.course_title} was cancelled.`
    );
  };

  const handleDelete = async (item: ClassSchedule) => {
    const yes = await confirmAction({
      title: `Delete ${shortClassName(item.course_title)}?`,
      text: "This removes the cancelled class from the timetable.",
      action: "Delete class",
      danger: true,
    });
    if (!yes) return;
    void run(
      () => deleteClassSchedule(item.id),
      () => `${item.course_title} was deleted.`
    );
  };

  return (
    <ManageShell
      title="Class timetable"
      description="Weekly and single date classes, including cancelled ones."
      notice={notice}
    >
      <div className="flex flex-wrap items-center gap-3">
        {canEdit && !editing && (
          <button type="button" onClick={() => openForm("new")} className={primaryButton}>
            Add class
          </button>
        )}
        {canEdit && !importing && (
          <button type="button" onClick={() => setImporting(true)} className={secondaryButton}>
            Import from spreadsheet
          </button>
        )}
        {canEdit && !showHistory && (
          <button type="button" onClick={() => setShowHistory(true)} className={secondaryButton}>
            History
          </button>
        )}
        {(tbaCount > 0 || needsLecturer) && (
          <button
            type="button"
            aria-pressed={needsLecturer}
            onClick={() => setNeedsLecturer(!needsLecturer)}
            className={`${pillTab(needsLecturer)} border border-line`}
          >
            Needs a lecturer ({tbaCount})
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
        {!needsLecturer && (
          <select
            aria-label="Which classes to show"
            className={`${inputClass} !w-auto`}
            value={show}
            onChange={(e) => setShow(e.target.value as typeof show)}
          >
            <option value="current">Current classes</option>
            <option value="finished">Finished</option>
            <option value="cancelled">Cancelled</option>
            <option value="all">All classes</option>
          </select>
        )}
        <input
          type="search"
          aria-label="Search classes"
          placeholder="Search class, batch, lecturer or room"
          className={`${inputClass} !w-72 max-w-full`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {canEdit && showHistory && (
        <ClassHistory
          key={historyVersion}
          onClose={() => setShowHistory(false)}
          onChanged={classes.reload}
        />
      )}

      {needsLecturer && lecturerNote?.ok && (
        <p role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {lecturerNote.text}
        </p>
      )}
      {needsLecturer && (
        <p className="text-sm text-stone-700">
          These classes have no lecturer (TBA), so the app cannot check that a lecturer is in only one
          room at a time. Type a name and press Save; the lecturer clash check runs when you do.
        </p>
      )}
      <datalist id="lecturer-options">
        {realLecturers.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>

      {canEdit && importing && (
        <TimetableImport
          rooms={rooms.data ?? []}
          canAddRooms={isAdmin}
          onClose={() => setImporting(false)}
          onSaved={() => {
            classes.reload();
            setHistoryVersion((v) => v + 1);
          }}
          onRoomAdded={rooms.reload}
        />
      )}

      {canEdit && editing && (
        <form onSubmit={handleSubmit} className={`${cardClass} p-6 space-y-4`}>
          <h2 className="font-semibold text-stone-900">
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
                {roomCampuses.map((name) => (
                  <optgroup key={name} label={name}>
                    {rooms.data
                      ?.filter((r) => r.campus === name)
                      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}, {r.campus}
                          {r.status === "maintenance" ? " (maintenance)" : ""}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            {TEXT_INPUTS.map(({ key, label }) => (
              <Field key={key} label={label}>
                <input
                  required
                  maxLength={120}
                  list={key === "lecturer_name" ? "lecturer-names" : undefined}
                  className={inputClass}
                  value={form[key]}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                />
              </Field>
            ))}
            <Field label="Single date (leave empty if weekly)">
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
            {!form.date && (
              <>
                <Field label="First day (optional)">
                  <input
                    type="date"
                    className={inputClass}
                    value={form.start_date}
                    onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                  />
                </Field>
                <Field label="Last day (optional)">
                  <input
                    type="date"
                    className={inputClass}
                    min={form.start_date || undefined}
                    value={form.end_date}
                    onChange={(e) => setForm({ ...form, end_date: e.target.value })}
                  />
                </Field>
              </>
            )}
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
          <datalist id="lecturer-names">
            {lecturers.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-stone-500">
              Common times (optional)
            </legend>
            <div className="flex flex-wrap gap-2">
              {CLASS_PERIODS.map((period) => {
                const chosen =
                  form.start_time === period.start && form.end_time === period.end;
                const status = periodStatus(period.start, period.end);
                return (
                  <button
                    key={period.label}
                    type="button"
                    aria-pressed={chosen}
                    onClick={() =>
                      setForm({ ...form, start_time: period.start, end_time: period.end })
                    }
                    className={`px-3 py-2 rounded-xl border text-left text-xs font-medium cursor-pointer ${
                      chosen
                        ? "border-[#DE0808] bg-red-50 text-stone-900"
                        : "border-stone-200 bg-white text-stone-700 hover:bg-stone-100"
                    }`}
                  >
                    <span className="block font-semibold">
                      {period.label}: {formatTimeRange(period.start, period.end)}
                    </span>
                    {status && (
                      <span
                        className={
                          status === "No class clash" ? "text-emerald-700" : "text-rose-700"
                        }
                      >
                        {status}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {form.start_time && form.end_time && periodStatus(form.start_time, form.end_time) && (
              <p className="text-sm text-stone-800">
                {formatTimeRange(form.start_time, form.end_time)}:{" "}
                <span
                  className={
                    periodStatus(form.start_time, form.end_time) === "No class clash"
                      ? "font-semibold text-emerald-700"
                      : "font-semibold text-rose-700"
                  }
                >
                  {periodStatus(form.start_time, form.end_time)}
                </span>
              </p>
            )}
            <p className="text-xs text-stone-500">
              Any start and end time works; these are only shortcuts. Approved events are checked when you save.
            </p>
          </fieldset>
          {form.date && (
            <label className="flex items-center gap-2 text-xs font-medium text-stone-700">
              <input
                type="checkbox"
                checked={form.replace_regular}
                onChange={(e) =>
                  setForm({ ...form, replace_regular: e.target.checked })
                }
              />
              Replace the regular class in this room and time on that date
            </label>
          )}
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? "Saving..." : "Save class"}
            </button>
            <button type="button" onClick={() => setEditing(null)} className={secondaryButton}>
              Close
            </button>
          </div>
        </form>
      )}

      <div className={`${cardClass} overflow-x-auto`}>
        <table className="stack-table w-full text-sm">
          <thead className="border-b border-line text-stone-700">
            <tr>
              <th className={headCell}>Class</th>
              <th className={headCell}>When</th>
              <th className={headCell}>Room</th>
              <th className={headCell}>Status</th>
              {canEdit && <th className={headCell}>Actions</th>}
            </tr>
          </thead>
          {groups.map(({ day, items }) => (
          <tbody key={day} className="divide-y divide-stone-200">
            <tr className="bg-stone-50">
              <th colSpan={canEdit ? 5 : 4} scope="colgroup" className="px-4 py-2 text-left text-sm font-semibold text-stone-950">
                {day}
                <span className="ml-2 font-normal text-stone-500">
                  {items.length} {items.length === 1 ? "class" : "classes"}
                </span>
              </th>
            </tr>
            {items.map((item) => {
              const cancelled = item.status === "cancelled";
              return (
                <tr key={item.id} data-animate="row" className={cancelled ? "text-stone-400" : ""}>
                  <td className={cell}>
                    <div className="font-semibold text-stone-950" title={item.course_title}>
                      {shortClassName(item.course_title)}
                    </div>
                    <div className="text-sm text-stone-600">
                      {item.course_code} · {item.batch} ·{" "}
                      {lecturerKey(item.lecturer_name) ? (
                        item.lecturer_name
                      ) : (
                        <span className="text-amber-700">Lecturer TBA</span>
                      )}
                    </div>
                    {canEdit && needsLecturer && missingLecturer(item) && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input
                          list="lecturer-options"
                          maxLength={120}
                          placeholder="Lecturer's name"
                          aria-label={`Lecturer for ${item.course_title}`}
                          className={`${inputClass} !w-56`}
                          value={lecturerDraft[item.id] ?? ""}
                          onChange={(e) => setLecturerDraft({ ...lecturerDraft, [item.id]: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void saveLecturer(item);
                            }
                          }}
                        />
                        <button
                          type="button"
                          disabled={savingLecturer !== null || !(lecturerDraft[item.id] ?? "").trim()}
                          onClick={() => saveLecturer(item)}
                          className={primaryButton}
                        >
                          {savingLecturer === item.id ? "Saving..." : "Save"}
                        </button>
                        {lecturerNote?.id === item.id && !lecturerNote.ok && (
                          <p role="alert" className="w-full text-sm text-rose-700">
                            {lecturerNote.text}
                          </p>
                        )}
                      </div>
                    )}
                  </td>
                  <td data-label="When" className={cell}>
                    <div className="font-medium text-stone-950 whitespace-nowrap">
                      {formatTimeRange(item.start_time, item.end_time)}
                    </div>
                    <div className="text-sm text-stone-600">
                      {item.date
                        ? `Only on ${formatDate(item.date)}`
                        : item.start_date && item.end_date
                          ? `${formatDate(item.start_date)} – ${formatDate(item.end_date)}`
                          : item.start_date
                            ? `From ${formatDate(item.start_date)}`
                            : item.end_date
                              ? `Until ${formatDate(item.end_date)}`
                              : "Every week"}
                    </div>
                    {item.replaces_class_ids?.length ? (
                      <div className="font-medium text-amber-700">
                        Replaces{" "}
                        {item.replaces_class_ids
                          .map(
                            (id) =>
                              classes.data?.find((c) => c.id === id)?.course_title ??
                              "a removed class"
                          )
                          .join(", ")}
                      </div>
                    ) : null}
                    {item.skipped_dates
                      ?.filter((date) => date >= today)
                      .map((date) => (
                        <div key={date} className="mt-1 flex items-center gap-2 text-amber-700">
                          <span className="text-sm">No class on {formatDate(date)}</span>
                          {canEdit && !cancelled && (
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={`Restore ${item.course_title} on ${date}`}
                              onClick={() =>
                                void run(
                                  () => restoreClassDate(item.id, date),
                                  () => `${item.course_title} meets on ${date} again.`
                                )
                              }
                              className={smallButton}
                            >
                              Bring back
                            </button>
                          )}
                        </div>
                      ))}
                  </td>
                  <td data-label="Room" className={cell}>
                    <div className="text-stone-950">{item.room_name}</div>
                    <div className="text-sm text-stone-600">{item.campus}</div>
                  </td>
                  <td data-label="Status" className={cell}>
                    <span
                      className={`${badge(
                        cancelled ? "rose" : stateOf(item) === "active" ? "mint" : "stone"
                      )} capitalize`}
                    >
                      {stateOf(item)}
                    </span>
                  </td>
                  {canEdit && (
                    <td className={cell}>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" disabled={busy} onClick={() => openForm(item)} className={smallButton}>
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
                              className={smallButton}
                            >
                              Reactivate
                            </button>
                            {isAdmin && (
                              <button type="button" disabled={busy} onClick={() => handleDelete(item)} className={smallButton}>
                                Delete
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            {!item.date && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  setSkipping({ id: item.id, date: nextMeeting(item, today) })
                                }
                                className={smallButton}
                              >
                                Skip a day
                              </button>
                            )}
                            <button type="button" disabled={busy} onClick={() => handleCancel(item)} className={smallButton}>
                              Cancel
                            </button>
                          </>
                        )}
                      </div>
                      {skipping?.id === item.id && !cancelled && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <input
                            type="date"
                            aria-label={`Date on which ${item.course_title} does not meet`}
                            className={`${inputClass} !w-auto`}
                            min={today}
                            max={item.end_date}
                            value={skipping.date}
                            onChange={(e) =>
                              setSkipping({ id: item.id, date: e.target.value })
                            }
                          />
                          <button
                            type="button"
                            disabled={busy || !skipping.date}
                            onClick={() => void handleSkip(item)}
                            className={primaryButton}
                          >
                            Skip this date
                          </button>
                          <button type="button" onClick={() => setSkipping(null)} className={secondaryButton}>
                            Close
                          </button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          ))}
        </table>
        <DataState
          loading={classes.loading}
          error={classes.error}
          empty={visible?.length === 0}
          emptyText={needsLecturer ? "Every active class has a lecturer." : "No classes found."}
          onRetry={classes.reload}
        />
      </div>
    </ManageShell>
  );
}

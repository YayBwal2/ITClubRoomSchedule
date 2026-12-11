"use client";

import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  getCampusTabs,
} from "@/lib/constants";
import {
  getTimeWindow,
  getTodayYangonDate,
} from "@/lib/firebase/collections";
import { addDays, weekOf } from "@/lib/class-dates";
import { TONES, Tone, pillTab } from "@/lib/ui";
import { shortClassName } from "@/lib/class-names";
import {
  Segment,
  dayWindow,
  formatClock,
  percentAcross,
  roomSegments,
} from "@/lib/day-timeline";
import { subscribeScheduleUpdates } from "@/lib/schedule-sync";
import { getScheduleBoard, getScheduleVersion } from "@/actions/bookings";
import { loadCurrentProfile } from "@/lib/profile-cache";
import { canEditTimetable } from "@/lib/permissions";
import { DaySchedule, Room } from "@/types/database";
import {
  ArrowsClockwiseIcon,
  CaretLeftIcon,
  CaretRightIcon,
} from "@phosphor-icons/react";
import LoadingRows from "@/components/LoadingRows";
import Link from "next/link";

interface GridSessionItem {
  id: string;
  time: string;
  startMinutes: number;
  endMinutes: number;
  category: string;
  room: string;
  campus: string;
  type: "BM Class" | "DC Class" | "DCBM Class" | "Club Activity";
  lecturerOrOrganizer?: string;
  proposalStatus?: "approved" | "pending";
  /** Someone else's booking: a coordinator only learns that the room is taken */
  hidden?: boolean;
}

// Every minute the grid asks whether anything changed (one read) and reloads
// only if so. A full reload every 10 minutes also catches changes made outside
// the app, such as in the Firebase console. It also reloads on window focus
// and after your own changes.
const CHECK_INTERVAL_MS = 60_000;
const FULL_RELOAD_MS = 10 * 60_000;

const subscribeNothing = () => () => {};

const PROGRAMME_TONES: Record<GridSessionItem["type"], Tone> = {
  "DC Class": "sky",
  "BM Class": "lilac",
  "DCBM Class": "plum",
  "Club Activity": "peach",
};

/** The colour and label of one session. Staff see what it is; others see less. */
function sessionStyle(session: GridSessionItem, isStaff: boolean) {
  const waiting = session.proposalStatus === "pending";
  if (session.hidden) {
    return {
      tone: waiting ? TONES.butter : TONES.lilac,
      title: waiting ? "Requested" : "Unavailable",
      note: "",
    };
  }
  // A coordinator's own booking stands out from everyone else's.
  const mine = !isStaff && session.proposalStatus !== undefined;
  const kind = waiting ? "Pending" : session.type === "Club Activity" ? "Club event" : session.type;
  const tone = mine
    ? TONES.peach
    : waiting
      ? TONES.butter
      : TONES[PROGRAMME_TONES[session.type]];
  return {
    tone,
    title: session.category,
    note: mine
      ? waiting
        ? "Yours, waiting"
        : "Yours, approved"
      : [session.lecturerOrOrganizer, kind].filter(Boolean).join(" · "),
  };
}

function SessionCard({ session, isStaff }: { session: GridSessionItem; isStaff: boolean }) {
  const { tone, title, note } = sessionStyle(session, isStaff);
  return (
    <div
      title={`${title}, ${formatClock(session.startMinutes)} – ${formatClock(session.endMinutes)}`}
      className={`flex-1 overflow-hidden rounded-xl px-3 py-2 text-left ${tone}`}
    >
      <p className="text-sm font-semibold leading-snug break-normal">{title}</p>
      <p className="text-xs">
        {formatClock(session.startMinutes)} – {formatClock(session.endMinutes)}
      </p>
      {note && <p className="text-xs break-words">{note}</p>}
    </div>
  );
}

/** A free stretch, which opens the booking form for people who may book. */
function FreeSlot({
  href,
  label,
  time,
}: {
  href: string | null;
  label: string;
  time: string;
}) {
  const base = `flex h-full min-h-12 w-full flex-col justify-center overflow-hidden rounded-xl px-3 py-2 text-left ${TONES.mint}`;
  const content = (
    <>
      <span className="text-sm font-semibold">Free</span>
      <span className="text-xs">{time}</span>
    </>
  );
  if (!href) return <span className={base}>{content}</span>;
  return (
    <Link href={href} aria-label={label} title={label} className={`${base} hover:bg-mint-strong`}>
      {content}
    </Link>
  );
}

export default function CalendarGrid() {
  const [selectedCampus, setSelectedCampus] = useState<string>("U Wisara");
  // Today is only known in the browser; the server render leaves it empty.
  const today = useSyncExternalStore(subscribeNothing, getTodayYangonDate, () => "");
  const [pickedDate, setPickedDate] = useState<string>("");
  const selectedDate = pickedDate || today;
  const [currentRole, setCurrentRole] = useState<string>("coordinator");
  const [hasDuties, setHasDuties] = useState(false);
  // Admins and class SSEs add classes; coordinators request rooms.
  const [addsClasses, setAddsClasses] = useState(false);
  const [liveRooms, setLiveRooms] = useState<Room[]>([]);
  // The loaded day is stored with its date, so one day is never shown as another.
  const [loaded, setLoaded] = useState<(DaySchedule & { date: string }) | null>(
    null
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState("");
  const [failure, setFailure] = useState<{
    date: string;
    message: string;
  } | null>(null);
  // Only the newest request may update the grid.
  const latestRequest = useRef(0);
  /** The change marker the grid was last loaded at, and when. */
  const seenVersion = useRef<string | null>(null);
  const lastFullLoad = useRef(0);

  const loadScheduleData = useCallback(async () => {
    if (!selectedDate) return;
    const request = ++latestRequest.current;
    const saved = localStorage.getItem("cfss_current_role");

    try {
      // Read the marker first, so a change made during this load is still
      // seen as new at the next check.
      const version = await getScheduleVersion().catch(() => ({ data: null }));
      const [profileRes, board] = await Promise.all([
        loadCurrentProfile(),
        getScheduleBoard(selectedDate),
      ]);

      if (request !== latestRequest.current) return;
      if (board.data) {
        seenVersion.current = version.data;
        lastFullLoad.current = Date.now();
      }

      if (profileRes.data) {
        setCurrentRole(profileRes.data.role);
        setHasDuties(Boolean(profileRes.data.sse_duties?.length));
        setAddsClasses(canEditTimetable(profileRes.data));
      } else if (saved) {
        setCurrentRole(saved);
      }

      // Show rooms as available only when every source loaded successfully.
      if (board.data) {
        setLiveRooms(board.data.rooms);
        setLoaded({ ...board.data.day, date: selectedDate });
        setFailure(null);
        setLastSyncedAt(
          new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          })
        );
      } else {
        setFailure({
          date: selectedDate,
          message: board.error || "Failed to load the timetable.",
        });
      }
    } catch {
      if (request !== latestRequest.current) return;
      setFailure({
        date: selectedDate,
        message: "Could not reach the server. Check your connection.",
      });
    }
    setIsSyncing(false);
  }, [selectedDate]);

  useEffect(() => {
    const initialTimer = setTimeout(() => {
      void loadScheduleData();
    }, 0);

    const unsubscribe = subscribeScheduleUpdates(() => {
      void loadScheduleData();
    });

    const interval = setInterval(async () => {
      if (document.hidden) return;
      if (Date.now() - lastFullLoad.current >= FULL_RELOAD_MS) {
        void loadScheduleData();
        return;
      }
      try {
        const version = await getScheduleVersion();
        if (version.data === null || version.data !== seenVersion.current) {
          void loadScheduleData();
        }
      } catch {
        void loadScheduleData();
      }
    }, CHECK_INTERVAL_MS);

    return () => {
      latestRequest.current += 1;
      clearTimeout(initialTimer);
      clearInterval(interval);
      unsubscribe();
    };
  }, [loadScheduleData]);

  const handleManualRefresh = () => {
    setIsSyncing(true);
    void loadScheduleData();
  };

  const campusTabs = useMemo(() => getCampusTabs(liveRooms), [liveRooms]);
  const rooms = useMemo(
    () => liveRooms.filter((r) => r.campus === selectedCampus),
    [liveRooms, selectedCampus]
  );
  const hasDayData = loaded !== null && loaded.date === selectedDate;
  const loadError = failure?.date === selectedDate ? failure.message : null;
  const isLive = hasDayData && !loadError;

  const isStaff = currentRole === "sse" || currentRole === "admin";

  // Helper to get ALL sessions for a room on the active campus & date
  const getSessionsForRoom = (room: Room): GridSessionItem[] => {
    if (!loaded || loaded.date !== selectedDate) return [];
    const inRoom = (item: { room_id: string; campus: string; room_name: string }) =>
      item.room_id === room.id ||
      (item.campus === selectedCampus && item.room_name === room.name);

    const scheduleItems: GridSessionItem[] = loaded.classes
      .filter(inRoom)
      .map((s) => ({
        id: s.id,
        time: `${s.start_time} - ${s.end_time}`,
        startMinutes: getTimeWindow(s).start,
        endMinutes: getTimeWindow(s).end,
        category: shortClassName(s.course_title),
        room: s.room_name,
        campus: s.campus,
        type: s.course_code.startsWith("DCBM")
          ? "DCBM Class"
          : s.course_code.startsWith("BM")
            ? "BM Class"
            : "DC Class",
        lecturerOrOrganizer: s.lecturer_name,
        hidden: !isStaff,
      }));

    const proposalItems: GridSessionItem[] = loaded.proposals
      .filter(inRoom)
      .map((p) => ({
        id: p.id,
        time: `${p.start_time} - ${p.end_time}`,
        startMinutes: getTimeWindow(p).start,
        endMinutes: getTimeWindow(p).end,
        category: p.title,
        room: p.room_name,
        campus: p.campus,
        type: "Club Activity",
        lecturerOrOrganizer: p.club_name,
        proposalStatus: p.status === "pending" ? "pending" : "approved",
        // The server blanks the owner of requests that are not yours.
        hidden: !isStaff && !p.coordinator_id,
      }));

    return [...scheduleItems, ...proposalItems];
  };

  const roomDays = rooms.map((room) => ({ room, sessions: getSessionsForRoom(room) }));
  const dayRange = dayWindow(roomDays.flatMap((day) => day.sessions));
  const layout = roomDays.map(({ room, sessions }) => ({
    room,
    segments: roomSegments(dayRange, sessions),
  }));
  const hours = Array.from(
    { length: (dayRange.end - dayRange.start) / 60 + 1 },
    (_, index) => dayRange.start + index * 60
  );
  const span = (segment: Segment<GridSessionItem>) =>
    `${formatClock(segment.start)} – ${formatClock(segment.end)}`;
  // A red line marks the time now, when today is shown.
  const nowMinutes =
    selectedDate && selectedDate === today
      ? (() => {
          const [h, m] = new Intl.DateTimeFormat("en-GB", {
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
            timeZone: "Asia/Yangon",
          })
            .format(new Date())
            .split(":")
            .map(Number);
          return h * 60 + m;
        })()
      : null;
  const showNow = nowMinutes !== null && nowMinutes > dayRange.start && nowMinutes < dayRange.end;

  /** What goes in one free or busy stretch of a room's day. */
  const segmentContent = (room: Room, segment: Segment<GridSessionItem>) => {
    if (segment.sessions.length === 0) {
      if (room.status !== "active") {
        return (
          <span className={`flex h-full min-h-12 w-full items-center rounded-xl px-3 py-2 text-sm ${TONES.stone}`}>
            Under maintenance
          </span>
        );
      }
      const dateParam = selectedDate ? `&date=${encodeURIComponent(selectedDate)}` : "";
      const href = addsClasses
        ? `/timetable?add=1&room=${encodeURIComponent(room.id)}${dateParam}&start=${segment.start}&end=${segment.end}`
        : currentRole === "coordinator"
          ? `/bookings?openModal=true&campus=${encodeURIComponent(selectedCampus)}&room=${encodeURIComponent(room.name)}${dateParam}&start=${segment.start}&end=${segment.end}`
          : null;
      return (
        <FreeSlot
          href={href}
          label={`${addsClasses ? "Add a class in" : "Book"} ${room.name}, ${span(segment)}`}
          time={span(segment)}
        />
      );
    }
    return (
      <div className="flex h-full flex-col gap-1">
        {segment.sessions.map((session) => (
          <SessionCard key={session.id} session={session} isStaff={isStaff} />
        ))}
      </div>
    );
  };

  const formatDay = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(
      new Date(`${date}T00:00:00Z`)
    );
  const dayName = selectedDate
    ? formatDay(selectedDate, { weekday: "long", day: "numeric", month: "long" })
    : "";
  const week = selectedDate ? weekOf(selectedDate) : [];
  const canBook = currentRole === "coordinator" || addsClasses;
  const roundButton =
    "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-line bg-white text-stone-800 hover:bg-stone-100 cursor-pointer disabled:opacity-50 disabled:cursor-default";
  const emptyMessage = !hasDayData
    ? loadError
    : rooms.length === 0
      ? "No classrooms in this campus."
      : null;

  return (
    <div className="space-y-4">
      <div data-animate="rise" className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-stone-950">
            {canBook ? "Which room is free?" : "Room schedule"}
          </h1>
          <p className="mt-1 text-sm text-stone-600">
            {dayName || "\u00a0"}
            {currentRole === "sse" && !hasDuties && " · View only"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-stone-500">
            {isLive
              ? `Updated ${lastSyncedAt}`
              : loadError
                ? hasDayData
                  ? `Out of date since ${lastSyncedAt}`
                  : "Not connected"
                : "Loading"}
          </span>
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isSyncing}
            className={roundButton}
            title="Refresh timetable"
            aria-label="Refresh timetable"
          >
            <ArrowsClockwiseIcon className={`w-4 h-4 ${isSyncing ? "animate-spin" : ""}`} aria-hidden="true" />
          </button>
          {canBook && (
            <Link
              href={
                addsClasses
                  ? `/timetable?add=1${selectedDate ? `&date=${encodeURIComponent(selectedDate)}` : ""}`
                  : `/bookings?openModal=true&campus=${encodeURIComponent(selectedCampus)}${selectedDate ? `&date=${encodeURIComponent(selectedDate)}` : ""}`
              }
              className="inline-flex h-10 items-center rounded-full px-4 bg-[#DE0808] hover:bg-[#C20707] text-white text-sm font-semibold"
            >
              {addsClasses ? "Add a class" : "Request a room"}
            </Link>
          )}
        </div>
      </div>

      {/* Week strip: one tap to change the day */}
      <div className="flex items-center gap-1 sm:gap-2">
        <button
          type="button"
          className={`${roundButton} max-sm:w-8`}
          aria-label="Previous week"
          disabled={!selectedDate}
          onClick={() => setPickedDate(addDays(selectedDate, -7))}
        >
          <CaretLeftIcon className="w-4 h-4" aria-hidden="true" />
        </button>
        <div className="grid min-h-16 flex-1 grid-cols-7 gap-1 sm:gap-2">
          {week.map((date) => {
            const isSelected = date === selectedDate;
            return (
              <button
                key={date}
                data-animate="row"
                type="button"
                aria-pressed={isSelected}
                aria-label={formatDay(date, { weekday: "long", day: "numeric", month: "long" })}
                onClick={() => setPickedDate(date)}
                className={`rounded-2xl py-2 text-center cursor-pointer ${
                  isSelected
                    ? "bg-[#DE0808] text-white"
                    : date === today
                      ? "bg-brand-soft text-brand-ink"
                      : "bg-white text-stone-700 hover:bg-stone-100"
                }`}
              >
                <span className="block text-xs">{formatDay(date, { weekday: "short" })}</span>
                <span className="block text-lg font-semibold tabular-nums">
                  {formatDay(date, { day: "numeric" })}
                </span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className={`${roundButton} max-sm:w-8`}
          aria-label="Next week"
          disabled={!selectedDate}
          onClick={() => setPickedDate(addDays(selectedDate, 7))}
        >
          <CaretRightIcon className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Campus tabs */}
        <div className="flex max-w-full flex-wrap gap-2">
          {campusTabs.map((campus) => {
            const isComingSoon = campus.status === "coming_soon";

            return (
              <button
                key={campus.id}
                type="button"
                disabled={isComingSoon}
                aria-pressed={selectedCampus === campus.name}
                onClick={() => !isComingSoon && setSelectedCampus(campus.name)}
                className={`${pillTab(selectedCampus === campus.name)} disabled:cursor-not-allowed disabled:text-stone-400 disabled:hover:bg-white`}
              >
                {campus.name}
                {isComingSoon && " (soon)"}
              </button>
            );
          })}
        </div>

        {/* Jump to any date */}
        <div className="flex items-center gap-2">
          <input
            type="date"
            aria-label="Date"
            value={selectedDate}
            onChange={(e) => setPickedDate(e.target.value)}
            className="h-10 rounded-full border border-line bg-white px-4 text-sm text-stone-900 cursor-pointer"
          />
          <button
            type="button"
            className={`${pillTab(false)} border border-line disabled:opacity-50 disabled:cursor-default`}
            disabled={selectedDate === today}
            onClick={() => setPickedDate("")}
          >
            Today
          </button>
        </div>
      </div>

      {hasDayData && loadError && (
        <p role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900">
          Could not refresh, so this timetable may be out of date. {loadError}
        </p>
      )}

      {!hasDayData && !loadError ? (
        <div className="rounded-2xl border border-line bg-white">
          <LoadingRows label="Loading the timetable..." rows={5} />
        </div>
      ) : emptyMessage ? (
        <p role="status" className="rounded-2xl border border-line bg-white py-12 px-4 text-center text-sm text-stone-600">
          {emptyMessage}
        </p>
      ) : (
        <>
          {/* Wide screens: rooms down the side, the clock across */}
          <div className="hidden md:block overflow-x-auto rounded-3xl border border-line bg-white p-4">
            <div className="min-w-[56rem]">
              <div className="flex">
                <div className="w-32 shrink-0 text-sm font-semibold text-stone-600">Room</div>
                <div className="relative h-6 flex-1" aria-hidden="true">
                  {hours.map((hour) => (
                    <span
                      key={hour}
                      className="absolute -translate-x-1/2 whitespace-nowrap text-xs text-stone-500 first:translate-x-0 last:-translate-x-full"
                      style={{ left: `${percentAcross(dayRange, hour)}%` }}
                    >
                      {formatClock(hour).replace(":00", "")}
                    </span>
                  ))}
                </div>
              </div>

              <ul className="mt-2 space-y-2">
                {layout.map(({ room, segments }) => (
                  <li key={room.id} data-animate="row" className="flex items-stretch">
                    <div className="w-32 shrink-0 self-center pr-2">
                      <span className="block text-sm font-semibold text-stone-950 break-words">{room.name}</span>
                      <span className="block text-xs text-stone-600">{room.capacity} seats</span>
                    </div>
                    <div
                      className="relative flex-1 rounded-2xl bg-stone-50"
                      style={{
                        height: `${Math.max(5, 4.75 * Math.max(1, ...segments.map((x) => x.sessions.length))) + 0.5}rem`,
                      }}
                    >
                      {/* Hour lines */}
                      {hours.slice(1, -1).map((hour) => (
                        <span
                          key={hour}
                          aria-hidden="true"
                          className="absolute inset-y-0 w-px bg-line"
                          style={{ left: `${percentAcross(dayRange, hour)}%` }}
                        />
                      ))}
                      {segments.map((segment) => (
                        <div
                          key={`${segment.start}-${segment.end}`}
                          data-animate="grow"
                          className="absolute inset-y-1 px-0.5"
                          style={{
                            left: `${percentAcross(dayRange, segment.start)}%`,
                            width: `${percentAcross(dayRange, segment.end) - percentAcross(dayRange, segment.start)}%`,
                          }}
                        >
                          {segmentContent(room, segment)}
                        </div>
                      ))}
                      {showNow && (
                        <span
                          aria-label={`Now, ${formatClock(nowMinutes)}`}
                          className="absolute inset-y-0 w-0.5 bg-[#DE0808]"
                          style={{ left: `${percentAcross(dayRange, nowMinutes)}%` }}
                        />
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Phones: one card for each room, read from top to bottom */}
          <ul className="md:hidden space-y-3">
            {layout.map(({ room, segments }) => (
              <li key={room.id} data-animate="row" className="rounded-3xl border border-line bg-white p-3">
                <h2 className="flex items-baseline justify-between gap-2 px-1 pb-2">
                  <span className="text-base font-semibold text-stone-950">{room.name}</span>
                  <span className="text-xs text-stone-600">{room.capacity} seats</span>
                </h2>
                <div className="space-y-2">
                  {segments.map((segment) => (
                    <div key={`${segment.start}-${segment.end}`} className="grid grid-cols-[6.5rem_1fr] gap-2">
                      <div className="self-center px-1 text-xs font-semibold text-stone-800">
                        {formatClock(segment.start)}
                        <span className="block font-normal text-stone-500">to {formatClock(segment.end)}</span>
                      </div>
                      <div className="flex flex-col">{segmentContent(room, segment)}</div>
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {/* Legend */}
      <ul aria-label="Colours" className="flex flex-wrap gap-2">
        {(isStaff
          ? ([
              ["mint", "Free"],
              ["sky", "DC class"],
              ["lilac", "BM class"],
              ["plum", "DCBM class"],
              ["peach", "Club event"],
              ["butter", "Pending request"],
            ] satisfies [Tone, string][])
          : ([
              ["mint", "Free"],
              ["lilac", "Unavailable"],
              ["butter", "Requested"],
              ["peach", "Your booking"],
            ] satisfies [Tone, string][])
        ).map(([tone, label]) => (
          <li key={label} className={`rounded-full px-3 py-1 text-xs font-semibold ${TONES[tone]}`}>
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}

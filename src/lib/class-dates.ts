/**
 * When a class actually meets. A class is either one-off (`date`) or weekly.
 * A weekly class may be limited to a date range, may skip single dates, and is
 * replaced for a day by a one-off class that lists it in `replaces_class_ids`.
 * Pure functions with no server code, so screens can use them too.
 */
import {
  getDayOfWeekFromDate,
  getTimeWindow,
  hasTimeOverlap,
} from "@/lib/firebase/collections";
import { ClassSchedule } from "@/types/database";

type Dated = Pick<
  ClassSchedule,
  | "id"
  | "status"
  | "date"
  | "day_of_week"
  | "start_date"
  | "end_date"
  | "skipped_dates"
  | "replaces_class_ids"
>;

export function isWithinRange(
  item: Pick<ClassSchedule, "start_date" | "end_date">,
  date: string
): boolean {
  return (
    (!item.start_date || date >= item.start_date) &&
    (!item.end_date || date <= item.end_date)
  );
}

/** Whether this class is timetabled on `date`, before considering replacements. */
export function occursOn(item: Dated, date: string): boolean {
  if (item.status === "cancelled") return false;
  if (item.date) return item.date === date;
  return (
    item.day_of_week === getDayOfWeekFromDate(date) &&
    isWithinRange(item, date) &&
    !item.skipped_dates?.includes(date)
  );
}

/** The classes that really meet on `date`: replaced weekly classes are left out. */
export function classesOnDate<T extends Dated>(classes: T[], date: string): T[] {
  const meeting = classes.filter((item) => occursOn(item, date));
  const replaced = new Set(
    meeting
      .filter((item) => item.date)
      .flatMap((item) => item.replaces_class_ids ?? [])
  );
  return meeting.filter((item) => !replaced.has(item.id));
}

/**
 * Dates a weekly class does not meet: the ones it skips, plus the ones on which
 * an active one-off class in `others` replaces it.
 */
export function missedDates(
  weekly: { id?: string; skipped_dates?: string[] },
  others: Dated[]
): Set<string> {
  const missed = new Set(weekly.skipped_dates ?? []);
  for (const other of others) {
    if (
      weekly.id &&
      other.date &&
      other.status !== "cancelled" &&
      other.replaces_class_ids?.includes(weekly.id)
    ) {
      missed.add(other.date);
    }
  }
  return missed;
}

export function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

/** The seven dates of the week holding `date`, Monday first. */
export function weekOf(date: string): string[] {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monday = addDays(date, -((weekday + 6) % 7));
  return Array.from({ length: 7 }, (_, offset) => addDays(monday, offset));
}

/** First date on or after `from` that falls on the given weekday. */
function firstWeekday(from: string, day: ClassSchedule["day_of_week"]): string {
  let date = from;
  while (getDayOfWeekFromDate(date) !== day) date = addDays(date, 1);
  return date;
}

interface WeeklySpan {
  start_date?: string;
  end_date?: string;
  missed: Set<string>;
}

/**
 * Whether two classes held on the same weekday ever meet in the same week, on or
 * after `from`.
 */
export function weeklyClassesShareADate(
  day: ClassSchedule["day_of_week"],
  a: WeeklySpan,
  b: WeeklySpan,
  from: string
): boolean {
  const start = [from, a.start_date, b.start_date]
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1)!;
  const end = [a.end_date, b.end_date]
    .filter((d): d is string => Boolean(d))
    .sort()[0];

  // Without an end date the loop still finishes: only so many dates are missed.
  for (let date = firstWeekday(start, day); !end || date <= end; date = addDays(date, 7)) {
    if (!a.missed.has(date) && !b.missed.has(date)) return true;
  }
  return false;
}

/** A time a class wants: one date, or weekly on `day` within an optional range. */
export interface ClassSlot {
  /** The class being edited, so it never clashes with itself */
  id?: string;
  date?: string;
  day: ClassSchedule["day_of_week"];
  start_date?: string;
  end_date?: string;
  skipped_dates?: string[];
  /** Weekly classes a one-off class replaces on its date */
  replaces?: string[];
  startMinutes: number;
  endMinutes: number;
}

/**
 * The first class among those `matches` selects (same room, same teacher) that
 * meets at an overlapping time on a date shared with `slot`. Weekly slots are
 * compared from `today` onwards.
 */
export function findClassClash<
  T extends Dated & Parameters<typeof getTimeWindow>[0],
>(
  slot: ClassSlot,
  classes: T[],
  today: string,
  matches: (item: T) => boolean
): T | undefined {
  const others = classes.filter((item) => item.id !== slot.id);
  const clashes = (item: T) => {
    const { start, end } = getTimeWindow(item);
    return (
      matches(item) &&
      start >= 0 &&
      end > start &&
      hasTimeOverlap(slot.startMinutes, slot.endMinutes, start, end)
    );
  };

  if (slot.date) {
    const replaced = new Set(slot.replaces ?? []);
    return classesOnDate(others, slot.date).find(
      (item) => !replaced.has(item.id) && clashes(item)
    );
  }

  const missed = missedDates(slot, others);
  return others.find((item) => {
    if (item.status === "cancelled" || !clashes(item)) return false;
    if (item.date) {
      return (
        item.date >= today &&
        getDayOfWeekFromDate(item.date) === slot.day &&
        isWithinRange(slot, item.date) &&
        !missed.has(item.date)
      );
    }
    return (
      item.day_of_week === slot.day &&
      weeklyClassesShareADate(
        slot.day,
        { start_date: slot.start_date, end_date: slot.end_date, missed },
        { ...item, missed: missedDates(item, others) },
        today
      )
    );
  });
}

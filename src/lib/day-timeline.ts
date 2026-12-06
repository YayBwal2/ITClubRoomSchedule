/**
 * Lays a room's day out on a clock, like the room spreadsheet: every class and
 * event sits at its own times, and the gaps between them are free. Classes do
 * not follow fixed periods (one may run 9:00 to 11:00, the next 9:30 to 12:20).
 * Pure functions, so they can be tested without a screen.
 */

interface Timed {
  startMinutes: number;
  endMinutes: number;
}

/** A stretch of a room's day: busy when it has sessions, free when it has none. */
export interface Segment<T> {
  start: number;
  end: number;
  sessions: T[];
}

/** The hours the timeline shows unless something falls outside them. */
const DAY_START = 8 * 60;
const DAY_END = 18 * 60;
/** Free time shorter than this is too short to offer for a booking. */
export const MIN_FREE_MINUTES = 30;

/** "9:00 AM" */
export function formatClock(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = String(minutes % 60).padStart(2, "0");
  return `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
}

const usable = (s: Timed) =>
  s.startMinutes >= 0 && s.endMinutes > s.startMinutes && s.endMinutes <= 24 * 60;

/** Whole hours from 8 AM to 6 PM, stretched to fit anything earlier or later. */
export function dayWindow(sessions: Timed[]): { start: number; end: number } {
  const timed = sessions.filter(usable);
  const earliest = Math.min(DAY_START, ...timed.map((s) => s.startMinutes));
  const latest = Math.max(DAY_END, ...timed.map((s) => s.endMinutes));
  return {
    start: Math.floor(earliest / 60) * 60,
    end: Math.min(24 * 60, Math.ceil(latest / 60) * 60),
  };
}

/**
 * The room's day from start to end of the window, in time order. Sessions that
 * overlap or touch share one busy segment. Free segments are only the gaps long
 * enough to book; shorter gaps are left out.
 */
export function roomSegments<T extends Timed>(
  window: { start: number; end: number },
  sessions: T[]
): Segment<T>[] {
  const sorted = sessions
    .filter(usable)
    .sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);

  const busy: Segment<T>[] = [];
  for (const session of sorted) {
    const last = busy[busy.length - 1];
    if (last && session.startMinutes <= last.end) {
      last.end = Math.max(last.end, session.endMinutes);
      last.sessions.push(session);
    } else {
      busy.push({ start: session.startMinutes, end: session.endMinutes, sessions: [session] });
    }
  }

  const segments: Segment<T>[] = [];
  let cursor = window.start;
  const addFree = (until: number) => {
    if (until - cursor >= MIN_FREE_MINUTES) {
      segments.push({ start: cursor, end: until, sessions: [] });
    }
  };
  for (const segment of busy) {
    addFree(segment.start);
    segments.push(segment);
    cursor = Math.max(cursor, segment.end);
  }
  addFree(window.end);
  return segments;
}

/** Where a time sits across the window, from 0 to 100. */
export function percentAcross(window: { start: number; end: number }, minutes: number): number {
  const clamped = Math.min(window.end, Math.max(window.start, minutes));
  return ((clamped - window.start) / (window.end - window.start)) * 100;
}

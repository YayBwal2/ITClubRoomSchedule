/** How dates and times are written on screen. */
import { parseTimeToMinutes } from "@/lib/firebase/collections";
import { formatClock } from "@/lib/day-timeline";

/** "30 Nov 2026" from "2026-11-30"; anything unexpected is shown as it is. */
export function formatDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

const formatTime = (time: string) => {
  const minutes = parseTimeToMinutes(time);
  return minutes < 0 ? time : formatClock(minutes);
};

/** "9:00 AM – 11:00 AM" */
export function formatTimeRange(start: string, end: string): string {
  return `${formatTime(start)} – ${formatTime(end)}`;
}

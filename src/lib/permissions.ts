/**
 * Who may change what. Pure functions, used by Server Actions to enforce and by
 * screens to decide what to show.
 *
 * An SSE starts view-only. An Admin gives them duties: "club" to answer club
 * room requests, "class" to maintain the class timetable.
 */
import { Profile, SseDuty } from "@/types/database";

export const SSE_DUTIES: readonly { value: SseDuty; label: string }[] = [
  { value: "club", label: "Club requests" },
  { value: "class", label: "Class timetable" },
];

type Who = Partial<Pick<Profile, "role" | "sse_duties">> | null | undefined;

export function hasDuty(who: Who, duty: SseDuty): boolean {
  return who?.role === "sse" && Boolean(who.sse_duties?.includes(duty));
}

/** Approve, reject, or suggest another slot for club room requests. */
export function canReviewRequests(who: Who): boolean {
  return who?.role === "admin" || hasDuty(who, "club");
}

/** Add, change, cancel and skip classes. */
export function canEditTimetable(who: Who): boolean {
  return who?.role === "admin" || hasDuty(who, "class");
}

/** Where a person starts after signing in. */
export function homePath(who: Who): string {
  if (canReviewRequests(who)) return "/admin";
  if (canEditTimetable(who)) return "/timetable";
  return who?.role === "sse" ? "/schedule" : "/bookings";
}

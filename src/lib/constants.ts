import { Room } from "@/types/database";
import { parseTimeToMinutes } from "@/lib/firebase/collections";

// Campus Configuration & Rooms matching user requirements:
// - U Wisara (Room 1-6)
// - Panchan Tower (Theater Room, Activity Room, Room 3 - 7)
// - Pyay Campus (Pyay Theater Room, Room 1 - 3)
// - Time City Campus (Coming Soon)
export interface CampusConfig {
  id: string;
  name: string;
  displayName: string;
  status: "active" | "coming_soon";
  rooms: Room[];
}

export const CAMPUSES_DATA: CampusConfig[] = [
  {
    id: "u-wisara",
    name: "U Wisara",
    displayName: "U Wisara Campus",
    status: "active",
    rooms: [
      { id: "uw-r1", name: "Room 1", campus: "U Wisara", building: "Main Wing", floor: 1, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "uw-r2", name: "Room 2", campus: "U Wisara", building: "Main Wing", floor: 1, capacity: 45, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "uw-r3", name: "Room 3", campus: "U Wisara", building: "Main Wing", floor: 2, capacity: 35, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "uw-r4", name: "Room 4", campus: "U Wisara", building: "Main Wing", floor: 2, capacity: 50, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "uw-r5", name: "Room 5", campus: "U Wisara", building: "East Wing", floor: 3, capacity: 30, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "uw-r6", name: "Room 6", campus: "U Wisara", building: "East Wing", floor: 3, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
    ],
  },
  {
    id: "panchan-tower",
    name: "Panchan Tower",
    displayName: "Panchan Tower Campus",
    status: "active",
    rooms: [
      { id: "pt-theater", name: "Theater Room", campus: "Panchan Tower", building: "Tower A", floor: 5, capacity: 120, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "pt-activity", name: "Activity Room", campus: "Panchan Tower", building: "Tower A", floor: 4, capacity: 60, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "pt-r3", name: "Room 3", campus: "Panchan Tower", building: "Tower A", floor: 3, capacity: 35, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "pt-r4", name: "Room 4", campus: "Panchan Tower", building: "Tower A", floor: 3, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "pt-r5", name: "Room 5", campus: "Panchan Tower", building: "Tower B", floor: 4, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "pt-r6", name: "Room 6", campus: "Panchan Tower", building: "Tower B", floor: 4, capacity: 45, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "pt-r7", name: "Room 7", campus: "Panchan Tower", building: "Tower B", floor: 5, capacity: 50, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
    ],
  },
  {
    id: "pyay-campus",
    name: "Pyay Campus",
    displayName: "Pyay Campus",
    status: "active",
    rooms: [
      { id: "py-theater", name: "Pyay Theater Room", campus: "Pyay Campus", building: "Auditorium", floor: 3, capacity: 100, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "py-r1", name: "Room 1", campus: "Pyay Campus", building: "Main Hall", floor: 1, capacity: 35, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "py-r2", name: "Room 2", campus: "Pyay Campus", building: "Main Hall", floor: 2, capacity: 40, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
      { id: "py-r3", name: "Room 3", campus: "Pyay Campus", building: "Main Hall", floor: 2, capacity: 45, has_ac: true, has_projector: true, has_whiteboard: true, status: "active" },
    ],
  },
  {
    id: "time-city",
    name: "Time City Campus",
    displayName: "Time City Campus (Coming Soon)",
    status: "coming_soon",
    rooms: [],
  },
];

/** "Time City Campus", "timecity" and "Time City" are the same campus. */
const campusKey = (name: string) =>
  name.toLowerCase().replace(/campus/g, "").replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/**
 * Known campuses, followed by any new campus that only exists on live rooms.
 * A "coming soon" campus opens by itself once it has a room. If its rooms were
 * saved under another spelling, that spelling is shown instead.
 */
export function getCampusTabs(rooms: Room[]): CampusConfig[] {
  const live = new Set(rooms.map((room) => room.campus));
  const liveKeys = new Set([...live].map(campusKey));
  const planned = CAMPUSES_DATA.filter(
    (campus) =>
      campus.status !== "coming_soon" ||
      live.has(campus.name) ||
      !liveKeys.has(campusKey(campus.name))
  ).map((campus): CampusConfig =>
    live.has(campus.name)
      ? { ...campus, displayName: campus.name, status: "active" }
      : campus
  );
  const known = new Set(CAMPUSES_DATA.map((campus) => campus.name));
  const added = [...live]
    .filter((name) => !known.has(name))
    .map((name): CampusConfig => ({
      id: name,
      name,
      displayName: name,
      status: "active",
      rooms: [],
    }));
  return [...planned, ...added];
}

// Helper to convert "HH:MM AM/PM" or "HH:MM" string to minutes from midnight
export function timeStringToMinutes(timeStr: string): number {
  const parsed = parseTimeToMinutes(timeStr);
  return parsed >= 0 ? parsed : 0;
}

// Convert minutes to "HH:MM AM/PM" string
export function minutesToDisplayTime(minutes: number): string {
  let h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const period = h >= 12 ? "PM" : "AM";
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  const minStr = m < 10 ? `0${m}` : `${m}`;
  return `${h}:${minStr} ${period}`;
}

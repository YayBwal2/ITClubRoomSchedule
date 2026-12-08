import { Room } from "@/types/database";

/** Always offered, and saved as their own yes/no fields on a room. */
export const BUILT_IN_FACILITIES = [
  { key: "has_projector", label: "Projector" },
  { key: "has_ac", label: "Air conditioning" },
  { key: "has_whiteboard", label: "Whiteboard" },
] as const;

export const MAX_FACILITIES = 20;
export const MAX_FACILITY_LENGTH = 40;

/** "Smart TV" and "smart  tv" are the same facility. */
export const facilityKey = (name: string) =>
  name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

const BUILT_IN_KEYS = new Set(BUILT_IN_FACILITIES.map((f) => facilityKey(f.label)));

/** Typed names, tidied: no blanks, repeats, or names of the built-in three. */
export function cleanFacilities(names: readonly string[]): string[] {
  const seen = new Set(BUILT_IN_KEYS);
  const result: string[] = [];
  for (const name of names) {
    const key = facilityKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(name.normalize("NFC").trim().replace(/\s+/g, " "));
  }
  return result;
}

/** Everything a room has, as shown to people. */
export function facilityNames(
  room: Pick<Room, "has_projector" | "has_ac" | "has_whiteboard" | "other_facilities">
): string[] {
  return [
    ...BUILT_IN_FACILITIES.filter(({ key }) => room[key]).map(({ label }) => label),
    ...(room.other_facilities ?? []),
  ];
}

/**
 * Common class times, offered as shortcuts in the class form. Classes are not
 * tied to them: any start and end time can be saved, and the room schedule
 * shows every class at its own times.
 */
export const CLASS_PERIODS = [
  { label: "Period 1", start: "09:00", end: "11:00" },
  { label: "Period 2", start: "11:30", end: "13:30" },
  { label: "Period 3", start: "14:00", end: "16:00" },
] as const;

/** Entries that stand for "no teacher chosen yet", so they never clash. */
const NOT_A_PERSON = new Set(["", "-", "tba", "tbc", "n/a", "na", "none"]);

/**
 * A teacher's name in comparable form, or "" when nobody is named. Capitals and
 * extra spaces are ignored; different spellings count as different people.
 */
export function lecturerKey(name: string | null | undefined): string {
  const key = (name ?? "")
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  return NOT_A_PERSON.has(key) ? "" : key;
}

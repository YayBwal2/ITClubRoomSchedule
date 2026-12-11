/**
 * Turns the college's room spreadsheet (the "Room KPI" workbook) into classes
 * for the timetable. The sheet is laid out for people: one sheet per campus,
 * a block per weekday with a row of clock times, a row per room, and merged
 * cells written in free text such as
 *   "Starting at (14.9.2026) DCBM B-31_L4 2nd Seme (CN), End of Feb 2027".
 * Every guess is shown to staff to check before anything is saved, so this
 * reads what it can and says what it is unsure about instead of failing.
 * Pure functions, so they can be tested without a file or a screen.
 */
import type { WorkbookSheet } from "@/lib/xlsx-read";

export type Weekday =
  | "Monday"
  | "Tuesday"
  | "Wednesday"
  | "Thursday"
  | "Friday"
  | "Saturday"
  | "Sunday";

export interface ImportRow {
  id: string;
  sheet: string;
  /** The room's name as written in the sheet */
  sheetRoom: string;
  /** Seats, from the sheet's student count or a number after the room's name */
  roomCapacity: number | null;
  day_of_week: Weekday;
  /** "HH:MM" */
  start_time: string;
  end_time: string;
  /** A single-day class; otherwise it repeats weekly */
  date: string;
  start_date: string;
  end_date: string;
  course_code: string;
  course_title: string;
  batch: string;
  lecturer_name: string;
  /** "text" when the times were written in the cell, "columns" when read from its position */
  timeFrom: "text" | "columns";
  /** The text this row was read from, and where */
  source: string;
  cell: string;
  warnings: string[];
  /** Ticked for import unless something important is unclear */
  include: boolean;
}

export interface ImportPreview {
  sheets: string[];
  rows: ImportRow[];
  /** The year used when a date leaves it out */
  year: number;
}

const WEEKDAYS: Weekday[] = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MAX_TEXT = 120;

const MONTH =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthNumber = (word: string) => MONTHS.indexOf(word.slice(0, 3).toLowerCase()) + 1;

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const isoDate = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const validDate = (y: number, m: number, d: number) =>
  m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m);
export const weekdayOf = (date: string) =>
  WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];

/** "Tues", "Thurs", "Wed" or "Monday" as a weekday. */
function readWeekday(text: string): Weekday | null {
  const word = text.trim().toLowerCase();
  if (!/^[a-z]{3,9}\.?$/.test(word)) return null;
  return WEEKDAYS.find((day) => day.toLowerCase().startsWith(word.slice(0, 3))) ?? null;
}

/** A header cell's clock time in minutes: a day fraction, or text like "12.:00 PM". */
function readHeaderTime(value: string | number): number | null {
  if (typeof value === "number") {
    return value > 0 && value < 1 ? Math.round(value * 1440) : null;
  }
  const match = value.trim().match(/^(\d{1,2})[.:]+(\d{2})?\s*(am|pm)?$/i);
  if (!match) return null;
  let hour = Number(match[1]) % 12;
  if (match[3]?.toLowerCase() === "pm" || (!match[3] && hour < 7)) hour += 12;
  return hour * 60 + Number(match[2] ?? 0);
}

/**
 * Header times as the sheet means them. Classes run in the daytime, so "0:30"
 * is 12:30 PM, and an "11:30 PM" between 11 AM and 1:30 PM is 11:30 AM.
 */
function daytime(times: number[]): number[] {
  const fixed = times.map((t) => (t < 7 * 60 ? t + 720 : t));
  return fixed.map((t, i) => {
    const before = fixed[i - 1];
    const after = fixed[i + 1];
    const tooLate = (before !== undefined && t - 720 >= before) || (after !== undefined && t > after);
    return t >= 720 && tooLate && t - 720 >= 7 * 60 ? t - 720 : t;
  });
}

/** A time range written in the text, such as "(9:30 AM to 12:00 PM)" or "2PM to 5PM". */
export function readTextTime(text: string): { start: number; end: number } | null {
  const match = text.match(
    /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|-|–)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?![a-z])/i
  );
  if (!match) {
    // "12:00 - 2:00": classes run in the daytime, so 1 to 6 o'clock is afternoon.
    const bare = text.match(/(?<![\d.])(\d{1,2}):(\d{2})\s*(?:to|-|–)\s*(\d{1,2}):(\d{2})(?![\d.])/i);
    if (!bare || Number(bare[1]) > 12 || Number(bare[3]) > 12) return null;
    const day = (h: number, m: number) => (h < 7 ? h + 12 : h) * 60 + m;
    const start = day(Number(bare[1]), Number(bare[2]));
    const end = day(Number(bare[3]), Number(bare[4]));
    return end > start ? { start, end } : null;
  }
  const endHour = Number(match[4]);
  const endMinute = Number(match[5] ?? 0);
  if (endHour > 12 || endMinute > 59 || Number(match[1]) > 12 || Number(match[2] ?? 0) > 59) {
    return null;
  }
  const toMinutes = (h: number, m: number, half: string) =>
    ((h % 12) + (half.toLowerCase() === "pm" ? 12 : 0)) * 60 + m;
  let end = toMinutes(endHour, endMinute, match[6]);
  // Classes run in the daytime: "12 AM" or "12:30 AM" at the end means noon.
  if (endHour === 12 && match[6].toLowerCase() === "am") end += 720;
  let start = toMinutes(Number(match[1]), Number(match[2] ?? 0), match[3] ?? match[6]);
  // "11:30 to 1:30 PM" starts in the morning.
  if (!match[3] && start > end) start -= 720;
  // "9 to 12 AM" and "9AM - 12:30AM" mean noon.
  if (end <= start) end += 720;
  if (start < 0 || end > 24 * 60 || end <= start) return null;
  return { start, end };
}

interface DateToken {
  index: number;
  year?: number;
  month: number;
  /** Missing when only a month is written, as in "End of Feb 2027" */
  day?: number;
}

/** Every date or month mentioned, in order. */
export function readDates(text: string): DateToken[] {
  const pattern = new RegExp(
    [
      "(?<numeric>\\b(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}|\\d{2})\\b)",
      `(?<dayMonth>\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*[-\\s]\\s*${MONTH}\\.?(?:\\s*[-\\s,]\\s*(\\d{4}))?)`,
      `(?<monthDay>\\b${MONTH}\\.?\\s+(\\d{1,2})(?!\\d)(?:\\s*,?\\s*(\\d{4}))?)`,
      `(?<monthYear>\\b${MONTH}\\.?\\s*[-\\s]?\\s*(\\d{4}))`,
      `(?<month>\\b${MONTH})`,
    ].join("|"),
    "gi"
  );
  const tokens: DateToken[] = [];
  const plain = text.replace(new RegExp(`\\b${MONTH}\\.?\\s+intake`, "gi"), (m) => " ".repeat(m.length));
  for (const m of plain.matchAll(pattern)) {
    const g = m.slice(1);
    let token: DateToken | null = null;
    if (m.groups?.numeric) {
      const year = Number(g[3]) < 100 ? 2000 + Number(g[3]) : Number(g[3]);
      token = { index: m.index, day: Number(g[1]), month: Number(g[2]), year };
    } else if (m.groups?.dayMonth) {
      token = { index: m.index, day: Number(g[5]), month: monthNumber(g[6]), year: g[7] ? Number(g[7]) : undefined };
    } else if (m.groups?.monthDay) {
      token = { index: m.index, month: monthNumber(g[9]), day: Number(g[10]), year: g[11] ? Number(g[11]) : undefined };
    } else if (m.groups?.monthYear) {
      token = { index: m.index, month: monthNumber(g[13]), year: Number(g[14]) };
    } else if (m.groups?.month) {
      token = { index: m.index, month: monthNumber(g[16]) };
    }
    if (token && token.month >= 1 && token.month <= 12) tokens.push(token);
  }
  return tokens;
}

interface DatePlan {
  date: string;
  dates: string[];
  start_date: string;
  end_date: string;
  warnings: string[];
  unsure: boolean;
}

/** When the class meets: one or more single days, or weekly between two dates. */
export function planDates(text: string, year: number): DatePlan {
  const plan: DatePlan = { date: "", dates: [], start_date: "", end_date: "", warnings: [], unsure: false };
  const tokens = readDates(text);
  const full = (t: DateToken, y: number) =>
    t.day !== undefined && validDate(y, t.month, t.day) ? isoDate(y, t.month, t.day) : "";
  const days = tokens.filter((t) => t.day !== undefined);
  const lower = text.toLowerCase();

  // One date and no range is a single day, as in "Award ceremony (1-Nov-2026)(2PM to 5PM)".
  const oneDate = days.length === 1 && tokens.length === 1 && !/start|stating|end of|months?\)/.test(lower);
  if (/(?:^|[^a-z])only(?![a-z])/.test(lower) || oneDate) {
    plan.dates = [...new Set(days.map((t) => full(t, t.year ?? year)).filter(Boolean))].sort();
    if (plan.dates.length === 0) {
      plan.warnings.push("Says “only”, but no date was found.");
      plan.unsure = true;
    }
    return plan;
  }

  const starting = /\bstart(?:ing|s)?\b|\bstating\b/.test(lower);
  let first: DateToken | undefined;
  let last: DateToken | undefined;
  if (starting) {
    first = days[0];
    last = tokens.find((t) => t.index > (days[0]?.index ?? Infinity));
  } else {
    for (const to of lower.matchAll(/\bto\b/g)) {
      const before = tokens.filter((t) => t.index < to.index).pop();
      const after = tokens.find((t) => t.index > to.index);
      if (before && after) {
        first = before;
        last = after;
        break;
      }
    }
    if (!first) {
      first = tokens[0];
      if (/end of/.test(lower)) last = tokens[1];
    }
  }

  if (!first) {
    plan.warnings.push("No dates found: it would repeat every week with no end.");
    plan.unsure = true;
    return plan;
  }

  const wraps = (a: DateToken, b: DateToken) =>
    a.month > b.month || (a.month === b.month && (a.day ?? 1) > (b.day ?? 31));
  let startYear = first.year ?? year;
  if (first.year === undefined && last?.year !== undefined) {
    startYear = wraps(first, last) ? last.year - 1 : last.year;
  }
  plan.start_date = first.day !== undefined ? full(first, startYear) : isoDate(startYear, first.month, 1);

  if (last) {
    let y = last.year ?? startYear;
    if (last.year === undefined && wraps(first, last)) y += 1;
    plan.end_date = last.day !== undefined ? full(last, y) : isoDate(y, last.month, lastDay(y, last.month));
  } else {
    const months = lower.match(/\((\d{1,2})\s*months?\)/);
    if (months && plan.start_date) {
      const start = new Date(`${plan.start_date}T00:00:00Z`);
      start.setUTCMonth(start.getUTCMonth() + Number(months[1]));
      start.setUTCDate(start.getUTCDate() - 1);
      plan.end_date = start.toISOString().slice(0, 10);
      plan.warnings.push(`Last day worked out from “${months[1]} months”.`);
    } else {
      plan.warnings.push("No last day found: it would repeat with no end.");
      plan.unsure = true;
    }
  }
  if (!plan.start_date) {
    plan.warnings.push("The first day could not be read.");
    plan.unsure = true;
  }
  if (first.year === undefined || (last && last.year === undefined)) {
    plan.warnings.push(`Year not written; ${startYear} assumed.`);
  }
  if (plan.start_date && plan.end_date && plan.end_date < plan.start_date) {
    plan.warnings.push("The last day is before the first day.");
    plan.unsure = true;
  }
  return plan;
}

/** "DCBM", "DC", "BM" or another short programme name, for the code and colour. */
function readCourseCode(text: string): string {
  if (/\bDCBM/i.test(text)) return "DCBM";
  if (/\bDC\b|\bDC[- ]?B?-?\d/i.test(text)) return "DC";
  if (/\bBM\b|\bBM[- ]?(?:B|Batch)?-?\s?\d/i.test(text)) return "BM";
  const word = text.match(/\b(MBA|UCLan|Wolver|ICM|CE|HNC|Term \d+)\b/i)?.[1];
  return word ? word.replace(/\s+/g, " ") : "Other";
}

function readBatch(text: string): string {
  const match = text.match(/\b(?:B|Batch)\s*-?\s*(\d+(?:\s*-\s*\d+)?)/i);
  return match ? `B-${match[1].replace(/\s+/g, "")}` : "-";
}

const EVENT_WORDS =
  /ceremony|ဆုပေးပွဲ|ကန်တော့|shooting|workshop|seminar|campus tour|interview|rehearsal|competition|orientation|anni|presentation|self study|exam/i;

/** Split a cell holding several bookings, as in "BM Batch 46 (Only 5 Sep 2026)/BM Batch 47 ...". */
const splitParts = (text: string) =>
  text
    .split(/\s*\/\s*|\n+|\t+/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => /[\p{L}]{3,}/u.test(part) && part.split(" ").length >= 2);

/** The year most often written in the workbook, for dates that leave it out. */
function commonYear(sheets: WorkbookSheet[], fallback: number): number {
  const counts = new Map<number, number>();
  for (const sheet of sheets) {
    for (const cell of sheet.cells) {
      if (typeof cell.value !== "string") continue;
      for (const m of cell.value.matchAll(/\b(20\d\d)\b/g)) {
        counts.set(Number(m[1]), (counts.get(Number(m[1])) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback;
}

const columnName = (col: number) => {
  let name = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
};

export function parseTimetableWorkbook(sheets: WorkbookSheet[], today: string): ImportPreview {
  const year = commonYear(sheets, Number(today.slice(0, 4)));
  const rows: ImportRow[] = [];
  const seen = new Set<string>();

  for (const sheet of sheets) {
    const mergeAt = new Map(sheet.merges.map((m) => [`${m.r1}:${m.c1}`, m]));
    const rowNumbers = [...new Set(sheet.cells.map((c) => c.row))].sort((a, b) => a - b);
    const cellsIn = (row: number) =>
      sheet.cells.filter((c) => c.row === row).sort((a, b) => a.col - b.col);

    // A header is a row with at least three clock times.
    const headers = rowNumbers.filter(
      (row) => cellsIn(row).filter((c) => readHeaderTime(c.value) !== null).length >= 3
    );

    headers.forEach((headerRow, blockIndex) => {
      const blockEnd = headers[blockIndex + 1] ?? Infinity;
      const timeCells = cellsIn(headerRow).filter((c) => readHeaderTime(c.value) !== null);
      const times = daytime(timeCells.map((c) => readHeaderTime(c.value) as number));
      const firstTimeCol = timeCells[0].col;
      const slots = timeCells.map((c, i) => ({ col: c.col, minutes: times[i] }));

      // The weekday is on the header row, or down the left of the block.
      let day: Weekday | null = null;
      for (const row of rowNumbers.filter((r) => r >= headerRow && r < blockEnd)) {
        const found = cellsIn(row)
          .filter((c) => c.col < firstTimeCol && typeof c.value === "string")
          .map((c) => readWeekday(c.value as string))
          .find(Boolean);
        if (found) {
          day = found;
          break;
        }
      }
      if (!day) return;

      const slotOf = (col: number) => {
        let index = 0;
        slots.forEach((slot, i) => {
          if (slot.col <= col) index = i;
        });
        return index;
      };

      for (const row of rowNumbers.filter((r) => r > headerRow && r < blockEnd)) {
        const left = cellsIn(row).filter((c) => c.col < firstTimeCol && typeof c.value === "string");
        const roomCell = left
          .map((c) => (c.value as string).replace(/\(\s*\d+\s*\)/g, " ").replace(/\s+/g, " ").trim())
          .filter((text) => !readWeekday(text) && /[a-z]/i.test(text) && text.length <= 60)
          .pop();
        if (!roomCell) continue;
        // "Number of Students" sits in its own column, or after the name: "Room- 1 (1st Floor)(56)".
        const capacityText = cellsIn(row)
          .filter((c) => c.col < firstTimeCol)
          .map((c) => (typeof c.value === "number" ? String(c.value) : c.value.match(/\(\s*(\d+)\s*\)/)?.[1]))
          .find((v) => v && Number(v) >= 1 && Number(v) <= 2000 && Number.isInteger(Number(v)));
        const roomCapacity = capacityText ? Number(capacityText) : null;

        for (const cell of cellsIn(row).filter((c) => c.col >= firstTimeCol)) {
          if (typeof cell.value !== "string") continue;
          const merge = mergeAt.get(`${row}:${cell.col}`);
          const lastCol = merge ? merge.c2 : cell.col;
          const startSlot = slotOf(cell.col);
          const spanStart = slots[startSlot].minutes;
          const nextSlot = slots.find((slot) => slot.col > lastCol && slot.minutes > spanStart);
          const spanEnd = nextSlot ? nextSlot.minutes : null;

          for (const part of splitParts(cell.value)) {
            const warnings: string[] = [];
            let include = true;

            const allDay = /\ball[\s-]?day\b/i.test(part) && !readTextTime(part);
            if (allDay) warnings.push("“All day” read as 9:00 AM to 5:00 PM.");
            const textTime = allDay ? { start: 9 * 60, end: 17 * 60 } : readTextTime(part);
            let start = textTime?.start ?? spanStart;
            let end = textTime?.end ?? spanEnd ?? spanStart + 60;
            if (!textTime && spanEnd === null) {
              warnings.push("End time guessed: the cell runs to the edge of the sheet.");
            }
            if (end <= start) {
              warnings.push("The times could not be worked out.");
              include = false;
              end = start + 60;
            }
            start = Math.max(0, Math.min(start, 23 * 60));
            end = Math.min(end, 24 * 60 - 1);

            const plan = planDates(part, year);
            warnings.push(...plan.warnings);
            if (plan.unsure) include = false;
            if (EVENT_WORDS.test(part)) warnings.push("Looks like an event, not a class.");

            const title = part.length > MAX_TEXT ? `${part.slice(0, MAX_TEXT - 1)}…` : part;
            if (part.length > MAX_TEXT) warnings.push("Name shortened to 120 characters.");

            const base = {
              sheet: sheet.name,
              sheetRoom: roomCell,
              roomCapacity,
              start_time: clock(start),
              end_time: clock(end),
              course_code: readCourseCode(part),
              course_title: title,
              batch: readBatch(part),
              lecturer_name: "TBA",
              timeFrom: textTime ? ("text" as const) : ("columns" as const),
              source: part,
              cell: `${columnName(cell.col)}${row}`,
            };

            const variants =
              plan.dates.length > 0
                ? plan.dates.map((date) => ({ date, start_date: "", end_date: "" }))
                : [{ date: "", start_date: plan.start_date, end_date: plan.end_date }];

            for (const when of variants) {
              const rowWarnings = [...warnings];
              let rowInclude = include;
              let rowDay: Weekday = day;
              if (when.date) {
                rowDay = weekdayOf(when.date);
                if (rowDay !== day) {
                  rowWarnings.push(`${when.date} is a ${rowDay}, but the sheet lists it under ${day}.`);
                }
                if (when.date < today) {
                  rowWarnings.push("This date has passed.");
                  rowInclude = false;
                }
              } else if (when.end_date && when.end_date < today) {
                rowWarnings.push("This class has already finished.");
                rowInclude = false;
              }

              const key = [sheet.name, roomCell, rowDay, when.date, when.start_date, when.end_date, base.start_time, base.end_time, part].join("|");
              if (seen.has(key)) continue;
              seen.add(key);
              rows.push({
                ...base,
                ...when,
                id: `${sheet.name}-${base.cell}-${rows.length}`,
                day_of_week: rowDay,
                warnings: rowWarnings,
                include: rowInclude,
              });
            }
          }
        }
      }
    });
  }

  return { sheets: sheets.map((s) => s.name), rows, year };
}

const simplify = (text: string) =>
  text
    .toLowerCase()
    .replace(/\(\s*\d+\s*\)/g, " ")
    .replace(/\b(campus|room kpi|kpi)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The app's campus that a sheet is most likely about, or "". */
export function guessCampus(sheetName: string, campuses: string[]): string {
  const sheet = simplify(sheetName).replace(/\s+/g, "");
  return (
    campuses.find((campus) => {
      const name = simplify(campus).replace(/\s+/g, "");
      return name.length > 0 && (sheet.includes(name) || name.includes(sheet));
    }) ?? ""
  );
}

/** The floor written in a room's name, as in "Room- 1 (1st Floor)" or "4th Floor", or 1. */
export function floorOf(sheetRoom: string): number {
  const match = sheetRoom.match(/(\d{1,2})\s*(?:st|nd|rd|th)\s*floor/i);
  return match ? Number(match[1]) : 1;
}

/** The app's room that a room name in the sheet most likely means, or "". */
export function guessRoom(
  sheetRoom: string,
  rooms: { id: string; name: string }[]
): string {
  const target = simplify(sheetRoom);
  const words = new Set(target.split(" "));
  let best = { id: "", score: 0 };
  for (const room of rooms) {
    const name = simplify(room.name);
    if (name === target) return room.id;
    const shared = name.split(" ").filter((word) => words.has(word));
    // Room numbers must agree: "Room 1" never matches "Room 2".
    const numbers = (text: string) => text.match(/\d+/g)?.join(",") ?? "";
    if (numbers(name) && !numbers(target).startsWith(numbers(name))) continue;
    const score = shared.length / name.split(" ").length + (target.includes(name) ? 1 : 0);
    if (score > best.score) best = { id: room.id, score };
  }
  return best.score >= 1 ? best.id : "";
}

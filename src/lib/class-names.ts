/**
 * Shorter class names for lists. Names imported from the room spreadsheet carry
 * their dates and times in the text ("Starting at (14.9.2026) DCBM B-31_L4 2nd
 * Seme (CN), End of Feb 2027"), which the lists already show in their own
 * columns. The saved name is never changed; this is only how it is shown.
 */
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DATE = `(?:\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}|\\d{1,2}\\s*-?\\s*${MONTH}\\.?(?:\\s*-?\\s*\\d{4})?|${MONTH}\\.?(?:\\s+\\d{1,2}(?!\\d))?(?:\\s*,?\\s*\\d{4})?)`;
const TIME = "\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?\\s*(?:to|-|–)\\s*\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)";

const PATTERNS: RegExp[] = [
  // "Starting at (14.9.2026)", "Starting (11.6.2026)", "Stating at (24.9.2026)"
  new RegExp(`\\b(?:starting|stating|starts?)\\s*(?:at|from)?\\s*\\(?\\s*${DATE}\\s*\\)?\\s*(?:to\\s*\\(?\\s*${DATE}\\s*\\)?)?`, "gi"),
  // ", End of Feb 2027", "End Date (Dec 2026 Last Week)"
  new RegExp(`,?\\s*-?\\s*end(?:\\s+of|\\s+date)?\\s*\\(?\\s*${DATE}(?:\\s+last\\s+week)?\\s*\\)?`, "gi"),
  // "(Only 5 Sep 2026)", "Only (5.11.2026)", "(13.10.2026 Only)"
  new RegExp(`\\(?\\s*\\bonly\\s*\\(?\\s*${DATE}\\s*\\)?\\s*\\)?|\\(?\\s*${DATE}\\s*\\)?\\s*only\\b\\s*\\)?`, "gi"),
  // "(Monday)"
  /\((?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\)/gi,
  /\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g,
  // Brackets holding only times, dates or "only ...": "(9:30 AM to 12:00 PM)",
  // "(September to November)", "(From Sept 28 to Nov)", "(Only 5 Sep 2026)", "(3 Months)"
  /\((?=[^()]*(?:\d|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))[^()]*\)/gi,
  // Loose times and "only" dates outside brackets
  new RegExp(`\\b${TIME}\\b`, "gi"),
];

const WEEKDAY = /^(mon|tue|wed|thu|fri|sat|sun)[a-z]*$/i;

/** Brackets that describe the class itself are kept: "(CN)", "(Sec-2)", "(1+2)". */
function keepBracket(text: string): boolean {
  const inside = text.slice(1, -1).trim();
  if (WEEKDAY.test(inside) || /\d{3,}|\bto\b|only|month/i.test(inside)) return false;
  return inside.length <= 5 || /^(sec(tion)?[- ]?\d|[A-Za-z]{1,10}$|L\d)/i.test(inside);
}

export function shortClassName(title: string): string {
  let text = title;
  for (const pattern of PATTERNS) {
    text = text.replace(pattern, (match) => (match.startsWith("(") && keepBracket(match) ? match : " "));
  }
  text = text
    .replace(/_/g, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s*[/,]\s*$/g, "")
    .replace(/^\s*[/,\-–]\s*/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,)])/g, "$1")
    .trim();
  return text.length >= 3 ? text : title.trim();
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { load } from "./helpers/fake-app.mjs";

const X = await load("lib/xlsx-read");
const T = await load("lib/timetable-import");

/** A small .xlsx file built in memory: a zip of the XML parts the reader needs. */
function makeXlsx(sheets) {
  const strings = [];
  const share = (text) => {
    const i = strings.indexOf(text);
    return i >= 0 ? i : strings.push(text) - 1;
  };
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const files = {
    "xl/workbook.xml": `<workbook><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
  };
  sheets.forEach((sheet, i) => {
    const rows = Object.entries(sheet.cells).map(([ref, value]) =>
      typeof value === "number" ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="s"><v>${share(value)}</v></c>`
    );
    const merges = (sheet.merges ?? []).map((m) => `<mergeCell ref="${m}"/>`).join("");
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData><row>${rows.join("")}</row></sheetData><mergeCells>${merges}</mergeCells></worksheet>`;
  });
  files["xl/sharedStrings.xml"] = `<sst>${strings.map((t) => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join("")}</sst>`;

  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8");
    const packed = deflateRawSync(raw);
    const nameBytes = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(head, nameBytes, packed);
    central.push(entry, nameBytes);
    offset += head.length + nameBytes.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}

// Day fractions, as Excel stores clock times
const t = (h, m = 0) => (h * 60 + m) / 1440;

// A Monday block like the college's sheet: times across, rooms down.
const SHEET = {
  name: "Sample Campus Room KPI",
  cells: {
    A1: "Monday", C1: t(9), E1: t(11, 30), G1: t(23, 30) /* means 11:30 AM */, I1: t(14), K1: t(16),
    B2: "Room- 1 (1st Floor)(56)",
    C2: "Starting at (14.9.2026) DCBM B-31_L4 2nd Seme (CN), End of Feb 2027",
    I2: "BM Batch 46 - IBO (Only 5 Oct 2026 & 12 Oct 2026)/Term-29",
    B3: "Room- 2 (1st Floor)",
    C3: "Sept Intake foundation Eco (From 28 Sept to Nov)",
    G3: "Korean Foundation 12:00 - 2:00 (Only 19.10.2026)",
    A5: "Tues", C5: t(9), E5: t(11, 30), I5: t(14), K5: t(16),
    B6: "Room- 1 (1st Floor)",
    C6: "Term 28 IC Batch-43-01 SSE Someone (September to November)",
    I6: "Movie Club Rehearsal (1:00PM - 4:00PM) 16.10.2026 only",
    K6: "Starting at (19.9.2026) to (30.6.2028) BSc Wolver Batch-2 All Day",
  },
  merges: ["C2:H2", "I2:J2", "C3:F3", "C6:H6"],
};
const read = (today = "2026-09-01") =>
  T.parseTimetableWorkbook(X.readWorkbook(makeXlsx([SHEET])), today);
const find = (preview, text) => preview.rows.filter((r) => r.source.includes(text));

test("the reader unpacks cells, text and merged ranges", () => {
  const [sheet] = X.readWorkbook(makeXlsx([SHEET]));
  assert.equal(sheet.name, "Sample Campus Room KPI");
  assert.equal(sheet.cells.find((c) => c.row === 1 && c.col === 1).value, "Monday");
  assert.ok(Math.abs(sheet.cells.find((c) => c.row === 1 && c.col === 3).value - t(9)) < 1e-9);
  assert.deepEqual(sheet.merges[0], { r1: 2, c1: 3, r2: 2, c2: 8 });
});

test("files that are not workbooks are refused", () => {
  assert.throws(() => X.readWorkbook(Buffer.from("not a zip file at all, just text")), /not a valid/);
});

test("a weekly class takes its room, weekday, span times and date range", () => {
  const [row] = find(read(), "DCBM B-31");
  assert.equal(row.sheetRoom, "Room- 1 (1st Floor)");
  assert.equal(row.roomCapacity, 56);
  assert.equal(T.floorOf(row.sheetRoom), 1);
  assert.equal(T.floorOf("4th Floor"), 4);
  assert.equal(T.floorOf("Studio Room"), 1);
  assert.equal(row.day_of_week, "Monday");
  // Merged over three slots: 9:00 until the 2 PM column (the "11:30 PM" header means 11:30 AM).
  assert.deepEqual([row.start_time, row.end_time, row.timeFrom], ["09:00", "14:00", "columns"]);
  assert.deepEqual([row.date, row.start_date, row.end_date], ["", "2026-09-14", "2027-02-28"]);
  assert.deepEqual([row.course_code, row.batch, row.lecturer_name], ["DCBM", "B-31", "TBA"]);
  assert.equal(row.include, true);
});

test("one cell can hold several bookings, and 'only' dates become single days", () => {
  const rows = find(read(), "BM Batch 46");
  assert.deepEqual(rows.map((r) => r.date), ["2026-10-05", "2026-10-12"]);
  assert.ok(rows.every((r) => r.day_of_week === "Monday" && r.start_time === "14:00" && r.end_time === "16:00"));
  // "Term-29" alone is not a class.
  assert.equal(find(read(), "Term-29").length, 0);
});

test("times written in the text win over the cell's position", () => {
  const [korean] = find(read(), "Korean");
  assert.deepEqual([korean.start_time, korean.end_time, korean.timeFrom], ["12:00", "14:00", "text"]);
  // 19 Oct 2026 is a Monday, the day the sheet lists it under.
  assert.equal(korean.date, "2026-10-19");
  assert.doesNotMatch(korean.warnings.join(), /sheet lists it/);
  const [movie] = find(read(), "Movie Club");
  assert.deepEqual([movie.start_time, movie.end_time, movie.date], ["13:00", "16:00", "2026-10-16"]);
  assert.equal(movie.day_of_week, "Friday");
  assert.match(movie.warnings.join(" "), /Friday, but the sheet lists it under Tuesday/);
  assert.match(movie.warnings.join(" "), /event/);
});

test("'All day' fills the working day", () => {
  const [wolver] = find(read(), "Wolver");
  assert.deepEqual([wolver.start_time, wolver.end_time, wolver.start_date, wolver.end_date], ["09:00", "17:00", "2026-09-19", "2028-06-30"]);
});

test("ranges read the dates around 'to', ignoring intake names", () => {
  const [eco] = find(read(), "foundation Eco");
  assert.deepEqual([eco.start_date, eco.end_date], ["2026-09-28", "2026-11-30"]);
  const [term] = find(read(), "Term 28 IC");
  assert.deepEqual([term.start_date, term.end_date, term.day_of_week], ["2026-09-01", "2026-11-30", "Tuesday"]);
  assert.match(term.warnings.join(), /Year not written; 2026 assumed/);
});

test("finished classes and past dates are shown but not ticked", () => {
  const later = read("2026-12-05");
  assert.equal(find(later, "foundation Eco")[0].include, false);
  assert.match(find(later, "foundation Eco")[0].warnings.join(), /already finished/);
  assert.equal(find(later, "DCBM B-31")[0].include, true);
});

test("dates and times in the college's own wording", () => {
  const plan = (text) => {
    const p = T.planDates(text, 2026);
    return p.dates.length ? p.dates.join(",") : `${p.start_date}..${p.end_date}`;
  };
  assert.equal(plan("BM Batch 48 (7 Dec to Mar)"), "2026-12-07..2027-03-31");
  assert.equal(plan("Wolver_Final Year_ Batch 4 (May to Dec 2026)"), "2026-05-01..2026-12-31");
  assert.equal(plan("S1st-ICMBMPM-20 ( 27 -Sept - 2026  to  - Feb - 2027)"), "2026-09-27..2027-02-28");
  assert.equal(plan("Starting at (2.10.2026) Korean Foundation (3 Months)"), "2026-10-02..2027-01-01");
  assert.equal(plan("MBA Batch 5 Self Study (22 Oct 2026Only)"), "2026-10-22");
  assert.equal(plan("BM B-47 (Stat) 12.10.26 (Monday)"), "2026-10-12");
  assert.equal(plan("Award ceremony (1-Nov-2026)(2PM to 5PM)"), "2026-11-01");
  assert.equal(T.planDates("Starting at (14.9.2026) DC B-8 2nd Seme", 2026).unsure, true);
  assert.deepEqual(T.readTextTime("( 9:30 AM to 12:00 PM)"), { start: 570, end: 720 });
  assert.deepEqual(T.readTextTime("11:30 to 1:30 PM"), { start: 690, end: 810 });
  assert.deepEqual(T.readTextTime("(9 to 12 AM)"), { start: 540, end: 720 });
  assert.deepEqual(T.readTextTime("(9:00-12:00)AM"), { start: 540, end: 720 });
  assert.equal(T.readTextTime("Batch-43-01 (14.9.2026)"), null);
});

test("sheet and room names are matched to the app's", () => {
  assert.equal(T.guessCampus("Pan Chan Tower Room KPI", ["U Wisara", "Panchan Tower", "Pyay Campus"]), "Panchan Tower");
  assert.equal(T.guessCampus("Pyay Campus Room KPI", ["U Wisara", "Panchan Tower", "Pyay Campus"]), "Pyay Campus");
  const rooms = [{ id: "a", name: "Room 1" }, { id: "b", name: "Room 2" }, { id: "c", name: "Studio" }];
  assert.equal(T.guessRoom("Room- 1 (1st Floor)", rooms), "a");
  assert.equal(T.guessRoom("Room- 2 (1st Floor)", rooms), "b");
  assert.equal(T.guessRoom("Studio Room", rooms), "c");
  assert.equal(T.guessRoom("Theater", rooms), "");
});

test("only timetable editors may read a spreadsheet, and only .xlsx files", async () => {
  const { as, reset } = await import("./helpers/fake-app.mjs");
  const I = await load("actions/timetable-import");
  reset();
  const form = (bytes, name = "rooms.xlsx") => {
    const data = new FormData();
    data.set("file", new File([bytes], name));
    return data;
  };
  as("coordinator");
  assert.match((await I.previewTimetableImport(form(makeXlsx([SHEET])))).error, /Forbidden/);
  as("admin");
  const ok = await I.previewTimetableImport(form(makeXlsx([SHEET])));
  assert.equal(ok.error, null);
  assert.ok(ok.data.rows.length >= 6);
  assert.match((await I.previewTimetableImport(form(Buffer.from("a,b"), "rooms.csv"))).error, /Only \.xlsx/);
  assert.match((await I.previewTimetableImport(form(Buffer.from("not a zip")))).error, /not a valid/);
  assert.match((await I.previewTimetableImport(new FormData())).error, /Choose the room spreadsheet/);
});

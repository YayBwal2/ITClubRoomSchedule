/**
 * Reads the cells of an .xlsx workbook on the server, with no extra packages.
 * An .xlsx file is a zip of XML files: this unpacks the few parts it needs
 * (sheet names, shared text, cells and merged ranges) and nothing else.
 * Sizes are capped so a damaged or hostile file cannot use up memory.
 */
import { inflateRawSync } from "node:zlib";

export interface SheetCell {
  row: number;
  col: number;
  /** Text, or a number (Excel stores times of day as fractions of a day). */
  value: string | number;
}

export interface MergedRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface WorkbookSheet {
  name: string;
  cells: SheetCell[];
  merges: MergedRange[];
}

const MAX_PART_BYTES = 20 * 1024 * 1024;
const MAX_ENTRIES = 2000;

/** The files inside a zip, by name. Only the names asked for are unpacked. */
function readZip(data: Buffer, wanted: (name: string) => boolean): Map<string, Buffer> {
  // The central directory is found from the "end of central directory" record.
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 66_000); i -= 1) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("This file is not a valid .xlsx workbook.");

  const count = data.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw new Error("This workbook has too many parts.");
  let offset = data.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();

  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > data.length || data.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("This workbook is damaged.");
    }
    const method = data.readUInt16LE(offset + 10);
    const compressedSize = data.readUInt32LE(offset + 20);
    const size = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const local = data.readUInt32LE(offset + 42);
    const name = data.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;

    if (!wanted(name)) continue;
    if (size > MAX_PART_BYTES) throw new Error("This workbook is too large to read.");
    if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) {
      throw new Error("This workbook is damaged.");
    }
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const raw = data.subarray(start, start + compressedSize);
    if (method === 0) files.set(name, Buffer.from(raw));
    else if (method === 8) files.set(name, inflateRawSync(raw, { maxOutputLength: MAX_PART_BYTES }));
    else throw new Error("This workbook uses a compression the app cannot read.");
  }
  return files;
}

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, code: string) => {
    const lower = code.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const point = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    return Number.isFinite(point) && point <= 0x10ffff ? String.fromCodePoint(point) : "";
  });
}

const attr = (tag: string, name: string) =>
  tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

/** All the text runs inside one piece of XML, joined. */
const textOf = (xml: string) =>
  [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1])).join("");

/** "C12" as a 1-based row and column. */
function position(ref: string): { row: number; col: number } | null {
  const match = ref.match(/^([A-Z]{1,3})(\d{1,7})$/);
  if (!match) return null;
  let col = 0;
  for (const letter of match[1]) col = col * 26 + (letter.charCodeAt(0) - 64);
  return { row: Number(match[2]), col };
}

export function readWorkbook(data: Buffer): WorkbookSheet[] {
  const files = readZip(
    data,
    (name) =>
      name === "xl/workbook.xml" ||
      name === "xl/_rels/workbook.xml.rels" ||
      name === "xl/sharedStrings.xml" ||
      /^xl\/worksheets\/[^/]+\.xml$/.test(name)
  );
  const workbook = files.get("xl/workbook.xml")?.toString("utf8");
  const relations = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8");
  if (!workbook || !relations) throw new Error("This file is not a valid .xlsx workbook.");

  const shared = [
    ...(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g),
  ].map((m) => textOf(m[1]));

  const targets = new Map<string, string>();
  for (const m of relations.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) {
      targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    }
  }

  const sheets: WorkbookSheet[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decodeXml(attr(m[0], "name") ?? "Sheet");
    const target = targets.get(attr(m[0], "r:id") ?? "");
    const xml = target ? files.get(target)?.toString("utf8") : undefined;
    if (!xml) continue;

    const cells: SheetCell[] = [];
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const where = position(attr(c[1], "r") ?? "");
      if (!where || !c[2]) continue;
      const type = attr(c[1], "t");
      const raw = c[2].match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value: string | number | undefined;
      if (type === "s" && raw !== undefined) value = shared[Number(raw)];
      else if (type === "inlineStr") value = textOf(c[2]);
      else if (type === "str" && raw !== undefined) value = decodeXml(raw);
      else if ((type === undefined || type === "n") && raw !== undefined) {
        const number = Number(raw);
        value = Number.isFinite(number) ? number : undefined;
      }
      if (typeof value === "string" ? value.trim() : value !== undefined) {
        cells.push({ ...where, value: value as string | number });
      }
    }

    const merges: MergedRange[] = [];
    for (const r of xml.matchAll(/<mergeCell\b[^>]*ref="([A-Z]+\d+):([A-Z]+\d+)"/g)) {
      const a = position(r[1]);
      const b = position(r[2]);
      if (a && b) merges.push({ r1: a.row, c1: a.col, r2: b.row, c2: b.col });
    }
    sheets.push({ name, cells, merges });
  }
  if (sheets.length === 0) throw new Error("No sheets were found in this workbook.");
  return sheets;
}

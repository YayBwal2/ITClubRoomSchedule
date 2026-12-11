/**
 * Fills the college's "Event Request Form for Clubs and Societies" (a Word
 * file) with a room request. Each answer is written straight after its label
 * in the form's own font, so the result looks like a hand-filled copy. The two
 * approval signatures stay blank for signing. Server only.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { readZipEntries, writeZip } from "@/lib/zip";

export interface EventFormAnswers {
  club: string;
  title: string;
  date: string;
  time: string;
  location: string;
  description: string;
  attendees: string;
  budget: string;
  budgetDetails: string;
  supplierNames: string;
  supplierPhones: string;
  organizerName: string;
  organizerRole: string;
  organizerEmail: string;
  organizerPhone: string;
  comments: string;
}

/** Where the blank form is kept; see next.config.ts for how it ships with the app. */
export const EVENT_FORM_TEMPLATE = path.join(process.cwd(), "assets", "event-request-form.docx");

export const loadEventFormTemplate = () => readFile(EVENT_FORM_TEMPLATE);

const escapeXml = (text: string) =>
  text
    // Characters XML cannot hold at all
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const textOf = (paragraph: string) =>
  [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");

/** The run style of a paragraph's last run, without bold, for an answer. */
function answerStyle(paragraph: string): string {
  const runs = [...paragraph.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)];
  const style = runs.at(-1)?.[1].match(/<w:rPr>[\s\S]*?<\/w:rPr>/)?.[0] ?? "";
  return style.replace(/<w:b(?:Cs)?(?:\s+w:val="[^"]*")?\s*\/>/g, "");
}

/** A run holding the text, with line breaks kept. */
function answerRun(style: string, text: string): string {
  const lines = text.split(/\r?\n/).map((line) => `<w:t xml:space="preserve">${escapeXml(line)}</w:t>`);
  return `<w:r>${style}${lines.join("<w:br/>")}</w:r>`;
}

type Placement = "after" | "below" | "blanks";

/** Which answer goes where, found by the label's text. */
const FIELDS: { label: RegExp; key: keyof EventFormAnswers; place: Placement }[] = [
  { label: /^Club\/Society Name\s*:?$/, key: "club", place: "after" },
  { label: /^Event Title\s*:?$/, key: "title", place: "after" },
  { label: /^Event Date\s*:?$/, key: "date", place: "after" },
  { label: /^Event Time\s*:?$/, key: "time", place: "after" },
  { label: /^Event Location\s*:?$/, key: "location", place: "after" },
  { label: /^Event Description\s*:/, key: "description", place: "below" },
  { label: /^Expected Number of Attendees\s*:?$/, key: "attendees", place: "after" },
  { label: /^Expected\s*Budget\s*:?$/, key: "budget", place: "after" },
  { label: /^Budget\s*Detail\s*:?$/, key: "budgetDetails", place: "after" },
  { label: /^Supplier Name\s*:$/, key: "supplierNames", place: "after" },
  { label: /^Supplier Ph No\.?\s*:?$/, key: "supplierPhones", place: "after" },
  { label: /^Name\s*:$/, key: "organizerName", place: "after" },
  { label: /^Role\s*:$/, key: "organizerRole", place: "after" },
  { label: /^Email\s*:$/, key: "organizerEmail", place: "after" },
  { label: /^Phone\s*:$/, key: "organizerPhone", place: "after" },
  { label: /^Additional Comments/, key: "comments", place: "blanks" },
];

/** The form's main text with the answers written in. */
export function fillFormXml(xml: string, answers: EventFormAnswers): string {
  const paragraphs = [...xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)];
  // "Supplier Name" appears twice; the one beside "Supplier Ph No." is filled.
  const lastIndex = new Map<keyof EventFormAnswers, number>();
  paragraphs.forEach((m, i) => {
    const text = textOf(m[0]).replace(/\s+/g, " ").trim();
    const field = FIELDS.find((f) => f.label.test(text));
    if (field) lastIndex.set(field.key, i);
  });

  let out = "";
  let cursor = 0;
  paragraphs.forEach((m, i) => {
    const paragraph = m[0];
    const text = textOf(paragraph).replace(/\s+/g, " ").trim();
    const field = FIELDS.find((f) => f.label.test(text));
    const value = field ? answers[field.key].trim() : "";
    out += xml.slice(cursor, m.index);
    cursor = m.index + paragraph.length;

    if (!field || !value || lastIndex.get(field.key) !== i) {
      out += paragraph;
      return;
    }
    const style = answerStyle(paragraph);
    // The label usually ends ": "; add a space only when it does not.
    const gap = /\s$/.test(textOf(paragraph)) ? "" : " ";
    if (field.place === "after") {
      out += paragraph.replace(/<\/w:p>$/, `${answerRun(style, `${gap}${value}`)}</w:p>`);
    } else if (field.place === "below") {
      const props = paragraph.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
      out += `${paragraph}<w:p>${props}${answerRun(style, value)}</w:p>`;
    } else {
      // Replace the "______" line with the answer.
      let replaced = false;
      const filled = paragraph.replace(
        /(<w:t(?:\s[^>]*)?>)[_\s]{3,}(<\/w:t>)/g,
        (_, open: string, close: string) => {
          if (replaced) return `${open}${close}`;
          replaced = true;
          return `<w:t xml:space="preserve">${escapeXml(` ${value}`)}${close}`;
        }
      );
      out += replaced ? filled : paragraph.replace(/<\/w:p>$/, `${answerRun(style, ` ${value}`)}</w:p>`);
    }
  });
  return out + xml.slice(cursor);
}

/** A filled copy of the form, as a .docx file. */
export function fillEventRequestForm(template: Buffer, answers: EventFormAnswers): Buffer {
  const parts = readZipEntries(template, () => true, "The Event Request Form template is damaged.");
  const documentXml = parts.get("word/document.xml");
  if (!documentXml) throw new Error("The Event Request Form template is damaged.");
  parts.set("word/document.xml", Buffer.from(fillFormXml(documentXml.toString("utf8"), answers), "utf8"));
  return writeZip([...parts].map(([name, data]) => ({ name, data })));
}

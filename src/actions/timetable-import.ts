"use server";

import { readWorkbook } from "@/lib/xlsx-read";
import { ImportPreview, parseTimetableWorkbook } from "@/lib/timetable-import";
import { getTodayYangonDate } from "@/lib/firebase/collections";
import { errorMessage, requireTimetableEditor } from "@/lib/firebase/action-helpers";

/** Server Actions accept up to 1 MB in all; leave room for the form's own bytes. */
const MAX_FILE_BYTES = 900 * 1024;

/**
 * Read the college's room spreadsheet and return the classes found in it, for
 * staff to check. Nothing is saved here: each class the reviewer keeps is
 * saved through createClassSchedule, with its usual checks.
 */
export async function previewTimetableImport(
  form: FormData
): Promise<{ data: ImportPreview | null; error: string | null }> {
  try {
    const auth = await requireTimetableEditor(
      "Forbidden: Only Admin or the class SSE can import the timetable."
    );
    if (!auth.ok) return { data: null, error: auth.error };

    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return { data: null, error: "Choose the room spreadsheet (.xlsx) first." };
    }
    if (!/\.xlsx$/i.test(file.name)) {
      return {
        data: null,
        error: "Only .xlsx files can be read. In Excel, use Save As and pick Excel Workbook (.xlsx).",
      };
    }
    if (file.size > MAX_FILE_BYTES) {
      return { data: null, error: "This file is over 900 KB, which is too large to read." };
    }

    const sheets = readWorkbook(Buffer.from(await file.arrayBuffer()));
    return { data: parseTimetableWorkbook(sheets, getTodayYangonDate()), error: null };
  } catch (err) {
    return { data: null, error: errorMessage(err, "The spreadsheet could not be read.") };
  }
}

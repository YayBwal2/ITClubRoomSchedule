/**
 * Emails a new room request to the events team, with the filled Event Request
 * Form attached, and records on the request whether it went. A failed email
 * never undoes the request: staff can send it again. Server only.
 */
import type { Firestore } from "firebase-admin/firestore";
import { COLLECTIONS } from "@/lib/firebase/collections";
import {
  EventFormAnswers,
  fillEventRequestForm,
  loadEventFormTemplate,
} from "@/lib/event-form";
import {
  eventRequestRecipient,
  graphMailConfigured,
  sendGraphMail,
} from "@/lib/email/graph-mail";
import { formatTimeRange } from "@/lib/format";
import { ActivityProposal, RequestEmailStatus } from "@/types/database";

const longDate = (date: string) => {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? date
    : new Intl.DateTimeFormat("en-GB", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(parsed);
};

export function requestFormAnswers(p: ActivityProposal): EventFormAnswers {
  const suppliers = p.suppliers ?? [];
  const equipment = p.requested_equipment ?? [];
  return {
    club: p.club_name,
    title: p.title,
    date: longDate(p.activity_date),
    time: formatTimeRange(p.start_time, p.end_time),
    location: `${p.room_name}, ${p.campus}`,
    description: p.description,
    attendees: String(p.expected_attendees),
    budget: p.expected_budget ?? "",
    budgetDetails: p.budget_details ?? "",
    supplierNames: suppliers.map((s) => s.name).filter(Boolean).join(", "),
    supplierPhones: suppliers.map((s) => s.phone).filter(Boolean).join(", "),
    organizerName: p.organizer_name || p.coordinator_name || "",
    organizerRole: p.organizer_role ?? "",
    organizerEmail: p.organizer_email ?? "",
    organizerPhone: p.organizer_phone ?? "",
    comments: [
      equipment.length > 0 ? `Equipment: ${equipment.join(", ")}.` : "",
      p.additional_requests ?? "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A file name Windows and Outlook accept. */
const safeFileName = (text: string) =>
  text.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

export function requestEmail(p: ActivityProposal) {
  const answers = requestFormAnswers(p);
  const rows: [string, string][] = [
    ["Club", answers.club],
    ["Event", answers.title],
    ["Date", answers.date],
    ["Time", answers.time],
    ["Room", answers.location],
    ["People", answers.attendees],
    ["Organizer", [answers.organizerName, answers.organizerEmail, answers.organizerPhone].filter(Boolean).join(", ")],
  ];
  const html = `<p>A new room request was sent from the room booking app. The filled Event Request Form is attached.</p>
<table cellpadding="4" style="border-collapse:collapse">${rows
    .filter(([, value]) => value)
    .map(([label, value]) => `<tr><td><b>${escapeHtml(label)}</b></td><td>${escapeHtml(value)}</td></tr>`)
    .join("")}</table>
<p>${escapeHtml(answers.description)}</p>
<p>The club SSE approves or rejects it in the app. This email was sent automatically.</p>`;
  return {
    subject: `Event request: ${p.title} (${p.club_name}, ${p.activity_date})`,
    html,
    fileName: `Event Request Form - ${safeFileName(p.club_name)} - ${p.activity_date}.docx`,
    answers,
  };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Email the request's form and record the outcome. Never throws. */
export async function emailRequestForm(
  db: Firestore,
  proposalId: string
): Promise<{ status: RequestEmailStatus; error: string | null }> {
  const ref = db.collection(COLLECTIONS.ACTIVITY_PROPOSALS).doc(proposalId);
  let outcome: { status: RequestEmailStatus; error: string | null };
  try {
    const snap = await ref.get();
    if (!snap.exists) return { status: "failed", error: "Request not found." };
    const proposal = { ...(snap.data() as ActivityProposal), id: snap.id };

    if (!graphMailConfigured()) {
      outcome = { status: "not_set_up", error: "Email is not set up yet." };
    } else {
      const email = requestEmail(proposal);
      const form = fillEventRequestForm(await loadEventFormTemplate(), email.answers);
      await sendGraphMail({
        to: eventRequestRecipient(),
        subject: email.subject,
        html: email.html,
        replyTo:
          proposal.organizer_email && EMAIL_PATTERN.test(proposal.organizer_email)
            ? proposal.organizer_email
            : undefined,
        attachments: [
          {
            name: email.fileName,
            contentType:
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            data: form,
          },
        ],
      });
      outcome = { status: "sent", error: null };
    }
  } catch (err) {
    console.error("Request email failed", err);
    const text = err instanceof Error && err.message.length < 200 ? err.message : "";
    outcome = { status: "failed", error: text || "The email could not be sent." };
  }

  try {
    await db.runTransaction(async (tx) => {
      if (!(await tx.get(ref)).exists) return;
      tx.update(ref, {
        email_status: outcome.status,
        email_error: outcome.error,
        ...(outcome.status === "sent" ? { email_sent_at: new Date().toISOString() } : {}),
      });
    });
  } catch (err) {
    console.error("Could not record the request email status", err);
  }
  return outcome;
}

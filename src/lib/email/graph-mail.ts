/**
 * Sends email from the college's Microsoft 365 through Microsoft Graph, with
 * an app registration (no mailbox password). Set up once by college IT; see
 * docs/SSE_HANDOVER.md, "Request emails". Server only.
 *
 * Settings, in .env.local or the host's environment:
 *   MS_GRAPH_TENANT_ID       the college's Microsoft Entra tenant (ID or domain)
 *   MS_GRAPH_CLIENT_ID       the app registration's client ID
 *   MS_GRAPH_CLIENT_SECRET   its client secret
 *   EVENT_REQUEST_EMAIL_FROM the mailbox the email is sent from
 *   EVENT_REQUEST_EMAIL_TO   where requests go (default event@strategyfirst.edu.mm)
 */

export const DEFAULT_EVENT_REQUEST_EMAIL_TO = "event@strategyfirst.edu.mm";
const TIMEOUT_MS = 15_000;

function settings() {
  const read = (name: string) => process.env[name]?.trim() || "";
  return {
    tenant: read("MS_GRAPH_TENANT_ID"),
    clientId: read("MS_GRAPH_CLIENT_ID"),
    secret: read("MS_GRAPH_CLIENT_SECRET"),
    from: read("EVENT_REQUEST_EMAIL_FROM"),
    to: read("EVENT_REQUEST_EMAIL_TO") || DEFAULT_EVENT_REQUEST_EMAIL_TO,
  };
}

export function graphMailConfigured(): boolean {
  const s = settings();
  return Boolean(s.tenant && s.clientId && s.secret && s.from);
}

export const eventRequestRecipient = () => settings().to;

let cachedToken: { value: string; expiresAt: number } | null = null;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const s = settings();
  const res = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(s.tenant)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: s.clientId,
        client_secret: s.secret,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  );
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!res.ok || !body.access_token) {
    throw new Error(
      `Microsoft sign-in for email failed (${body.error || res.status}). Check the app registration settings.`
    );
  }
  cachedToken = {
    value: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
  };
  return cachedToken.value;
}

export interface MailAttachment {
  name: string;
  contentType: string;
  data: Buffer;
}

export async function sendGraphMail(message: {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  attachments?: MailAttachment[];
}): Promise<void> {
  if (!graphMailConfigured()) throw new Error("Email is not set up yet.");
  const s = settings();
  const res = await fetch(
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(s.from)}/sendMail`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          subject: message.subject,
          body: { contentType: "HTML", content: message.html },
          toRecipients: [{ emailAddress: { address: message.to } }],
          ...(message.replyTo
            ? { replyTo: [{ emailAddress: { address: message.replyTo } }] }
            : {}),
          attachments: (message.attachments ?? []).map((file) => ({
            "@odata.type": "#microsoft.graph.fileAttachment",
            name: file.name,
            contentType: file.contentType,
            contentBytes: file.data.toString("base64"),
          })),
        },
        saveToSentItems: true,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  );
  if (res.status === 401) cachedToken = null;
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
    throw new Error(
      `Microsoft did not send the email (${body.error?.code || res.status}).`
    );
  }
}

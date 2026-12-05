/**
 * The sign-in box takes an email or a username. A username is the part before
 * "@sfic.edu.mm"; "admin", "sse" and "coordinator" are the demo accounts.
 */
const ROLE_EMAIL_ALIASES: Record<string, string> = {
  admin: "admin@sfic.edu.mm",
  sse: "sse@sfic.edu.mm",
  coordinator: "coordinator@sfic.edu.mm",
};

export function resolveLoginEmail(usernameOrEmail: string): string {
  const cleaned = usernameOrEmail.trim().toLowerCase();
  if (cleaned.includes("@")) {
    return cleaned;
  }
  return ROLE_EMAIL_ALIASES[cleaned] || `${cleaned}@sfic.edu.mm`;
}

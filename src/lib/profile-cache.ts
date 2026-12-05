/**
 * Browser-only sharing of the signed-in profile. Next.js sends Server Actions one
 * at a time, so every repeated profile request delays the data behind it.
 *
 * This only decides what a screen shows. Each Server Action still checks the
 * caller's session and role itself.
 */
import { getCurrentProfile } from "@/actions/profiles";

const KEEP_FOR_MS = 60_000;

type Result = Awaited<ReturnType<typeof getCurrentProfile>>;

let saved: { at: number; request: Promise<Result> } | null = null;

export function loadCurrentProfile(): Promise<Result> {
  // Module memory on the server is shared between users: never keep it there.
  if (typeof window === "undefined") return getCurrentProfile();
  if (saved && Date.now() - saved.at < KEEP_FOR_MS) return saved.request;

  const entry = { at: Date.now(), request: getCurrentProfile() };
  saved = entry;
  // A failure is not kept, so the next screen asks again.
  const drop = () => {
    if (saved === entry) saved = null;
  };
  entry.request.then((result) => {
    if (!result.data) drop();
  }, drop);
  return entry.request;
}

/** Call after signing in or out, or after the profile changes. */
export function forgetCurrentProfile(): void {
  saved = null;
}

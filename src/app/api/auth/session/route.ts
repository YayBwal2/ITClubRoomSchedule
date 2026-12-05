import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getFirebaseAdmin, isFirebaseAdminConfigured } from "@/lib/firebase/admin";
import { COLLECTIONS } from "@/lib/firebase/collections";
import { isRateLimited, isRateLimitedLocally } from "@/lib/rate-limit";
import { Profile } from "@/types/database";

const SESSION_COOKIE_NAME = "cfss_session";
const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
// A session may only be created straight after the password was entered.
const MAX_SIGN_IN_AGE_SECONDS = 5 * 60;
const TOO_MANY_SIGN_INS = "Too many sign-in attempts. Please wait a minute.";

/** Browsers send Origin on POST and DELETE; refuse requests from other sites. */
function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) return fail("Request refused.", 403);
    if (!isFirebaseAdminConfigured()) {
      return fail("Firebase Admin is not configured on the server.", 500);
    }

    const body = (await request.json()) as { idToken?: unknown };
    if (typeof body?.idToken !== "string" || !body.idToken) {
      return fail("Missing idToken.", 400);
    }

    // First guard, per instance, before doing any work. Generous, because a
    // whole campus may share one public address.
    const address =
      request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    if (isRateLimitedLocally(`session-address:${address}`, 60, 60_000)) {
      return fail(TOO_MANY_SIGN_INS, 429);
    }

    const { auth, db } = getFirebaseAdmin();
    const decoded = await auth.verifyIdToken(body.idToken, true);
    if (Date.now() / 1000 - decoded.auth_time > MAX_SIGN_IN_AGE_SECONDS) {
      return fail("Please sign in again.", 401);
    }
    // Shared across instances, keyed by the verified account.
    if (await isRateLimited(db, `session:${decoded.uid}`, 20, 60_000)) {
      return fail(TOO_MANY_SIGN_INS, 429);
    }

    // A Firebase account alone grants nothing: an Admin must first create the
    // profile that gives it a role. Signing in never creates one.
    const profileSnap = await db
      .collection(COLLECTIONS.PROFILES)
      .doc(decoded.uid)
      .get();
    if (!profileSnap.exists) {
      return fail(
        "This account has not been given access. Please contact Admin.",
        403
      );
    }

    const profile = { id: profileSnap.id, ...profileSnap.data() } as Profile;
    if (profile.is_active === false) {
      return fail(
        "This account has been deactivated. Please contact Admin.",
        403
      );
    }

    const sessionCookie = await auth.createSessionCookie(body.idToken, {
      expiresIn: FIVE_DAYS_MS,
    });

    const response = NextResponse.json({ profile });
    response.cookies.set(SESSION_COOKIE_NAME, sessionCookie, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: Math.floor(FIVE_DAYS_MS / 1000),
    });

    return response;
  } catch (err: unknown) {
    console.error("Failed to create session", err);
    return fail("Could not sign you in. Please try again.", 401);
  }
}

/** Sign out: revoke the user's refresh tokens (all devices) and clear the cookie. */
export async function DELETE(request: Request) {
  if (!isSameOrigin(request)) return fail("Request refused.", 403);

  const sessionCookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (sessionCookie && isFirebaseAdminConfigured()) {
    try {
      const { auth } = getFirebaseAdmin();
      const { uid } = await auth.verifySessionCookie(sessionCookie);
      await auth.revokeRefreshTokens(uid);
    } catch (err) {
      // An expired or invalid cookie has nothing to revoke; still clear it.
      console.error("Could not revoke the session", err);
    }
  }

  const response = NextResponse.json({ success: true });
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}

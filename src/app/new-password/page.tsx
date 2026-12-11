"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { setNewPassword } from "@/actions/passwords";
import {
  signInAndCreateSession,
  signOutAndClearSession,
} from "@/lib/firebase/auth-client";
import { forgetCurrentProfile, loadCurrentProfile } from "@/lib/profile-cache";
import { homePath } from "@/lib/permissions";
import { Profile } from "@/types/database";

const homeFor = (profile: Profile) =>
  profile.role === "admin" ? "/admin" : homePath(profile);

/**
 * First sign-in with a temporary password from an Admin: choose your own
 * before anything else. The Navbar sends such accounts here from any page.
 */
export default function NewPasswordPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    forgetCurrentProfile();
    loadCurrentProfile().then((res) => {
      if (cancelled) return;
      if (!res.data) router.replace("/login");
      else if (!res.data.must_change_password) router.replace(homeFor(res.data));
      else setProfile(res.data);
    });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const submit = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!profile) return;
    setError(null);
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== again) return setError("The two passwords do not match.");

    setBusy(true);
    let saved = false;
    try {
      const res = await setNewPassword(password);
      if (!res.success) {
        setError(res.error || "The password could not be saved.");
        return;
      }
      saved = true;
      // Saving it signed the account out everywhere; sign in with the new one.
      const fresh = await signInAndCreateSession(profile.email, password);
      router.replace(homeFor(fresh));
    } catch {
      if (!saved) {
        setError("Could not reach the server. Check your connection.");
        return;
      }
      await signOutAndClearSession();
      router.replace("/login");
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    await signOutAndClearSession();
    router.replace("/login");
  };

  const fieldClass =
    "w-full h-11 rounded-xl border border-line bg-white px-3 text-base text-stone-950 outline-none focus:border-stone-950 focus:ring-1 focus:ring-stone-950";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div
        className="fixed inset-0 -z-10 bg-cover bg-center bg-no-repeat"
        style={{ backgroundImage: "url('/login-bg.webp')" }}
      />
      <div
        data-animate="rise"
        className="my-auto w-full max-w-sm rounded-3xl border border-line bg-white px-6 py-8 sm:px-8"
      >
        <Image
          src="/s1st-portrait.png"
          alt="Strategy First International College"
          width={120}
          height={125}
          priority
          className="mx-auto object-contain select-none"
        />
        <h1 className="mt-6 text-center text-xl font-bold text-stone-950">
          Choose your password
        </h1>
        {profile ? (
          <form onSubmit={submit} className="mt-4 space-y-4">
            <p className="text-sm text-stone-600">
              {profile.full_name}, you signed in with a temporary password from an Admin.
              Choose your own to continue. Only you will know it.
            </p>
            <div>
              <label htmlFor="new-password" className="mb-1 block text-sm text-stone-700">
                New password
              </label>
              <div className="relative">
                <input
                  id="new-password"
                  type={show ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  maxLength={128}
                  autoComplete="new-password"
                  className={`${fieldClass} pr-12`}
                />
                <button
                  type="button"
                  onClick={() => setShow(!show)}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-stone-500 hover:text-stone-950 cursor-pointer"
                  aria-label={show ? "Hide passwords" : "Show passwords"}
                >
                  {show ? (
                    <EyeSlashIcon className="w-5 h-5" aria-hidden="true" />
                  ) : (
                    <EyeIcon className="w-5 h-5" aria-hidden="true" />
                  )}
                </button>
              </div>
              <p className="mt-1 text-xs text-stone-500">At least 8 characters.</p>
            </div>
            <div>
              <label htmlFor="new-password-again" className="mb-1 block text-sm text-stone-700">
                New password again
              </label>
              <input
                id="new-password-again"
                type={show ? "text" : "password"}
                value={again}
                onChange={(e) => setAgain(e.target.value)}
                required
                maxLength={128}
                autoComplete="new-password"
                className={fieldClass}
              />
            </div>
            {error && (
              <p
                role="alert"
                className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
              >
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={busy}
              className="h-11 w-full rounded-full bg-[#DE0808] hover:bg-[#C20707] text-base font-semibold text-white disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Saving..." : "Save and continue"}
            </button>
            <button
              type="button"
              onClick={leave}
              className="w-full text-center text-sm text-stone-700 underline underline-offset-2 cursor-pointer"
            >
              Log out
            </button>
          </form>
        ) : (
          <p className="mt-4 text-center text-sm text-stone-600">Loading...</p>
        )}
      </div>
    </div>
  );
}

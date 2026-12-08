"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EyeIcon, EyeSlashIcon, UserIcon } from "@phosphor-icons/react";
import { updateOwnProfile } from "@/actions/profiles";
import { forgetCurrentProfile, loadCurrentProfile } from "@/lib/profile-cache";
import {
  changeFirebasePassword,
  signOutAndClearSession,
} from "@/lib/firebase/auth-client";
import { SSE_DUTIES } from "@/lib/permissions";
import {
  cardClass,
  inputClass,
  primaryButton,
  secondaryButton,
} from "@/components/manage/shared";
import { Profile, UserRole } from "@/types/database";

const ROLE_NAMES: Record<UserRole, string> = {
  admin: "School Operations Admin",
  sse: "Student Services Executive",
  coordinator: "Club Coordinator",
};

type Message = { type: "success" | "error"; text: string };

const PASSWORD_FIELDS = [
  { key: "current", label: "Current password", autoComplete: "current-password" },
  { key: "next", label: "New password", autoComplete: "new-password" },
  { key: "confirm", label: "New password again", autoComplete: "new-password" },
] as const;

const NO_PASSWORDS = { current: "", next: "", confirm: "" };

export default function ProfilePage() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [avatar, setAvatar] = useState("");
  const [passwords, setPasswords] = useState(NO_PASSWORDS);
  const [showPasswords, setShowPasswords] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  // null: not editing. Otherwise the name and phone being typed.
  const [edit, setEdit] = useState<{ name: string; phone: string } | null>(null);
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailsMessage, setDetailsMessage] = useState<Message | null>(null);

  useEffect(() => {
    let cancelled = false;
    const savedAvatar = localStorage.getItem("cfss_user_avatar");

    loadCurrentProfile().then((res) => {
      if (cancelled) return;
      if (savedAvatar) setAvatar(savedAvatar);
      if (res.data) setProfile(res.data);
      else setLoadError(res.error || "Your profile could not be loaded.");
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // The picture is kept in this browser only.
  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64 = reader.result as string;
      setAvatar(base64);
      localStorage.setItem("cfss_user_avatar", base64);
    };
    reader.readAsDataURL(file);
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const fail = (text: string) => setMessage({ type: "error", text });
    if (!passwords.current || !passwords.next || !passwords.confirm) {
      return fail("Please fill in all password fields.");
    }
    if (passwords.next !== passwords.confirm) {
      return fail("The new passwords do not match.");
    }
    if (passwords.next.length < 8) {
      return fail("The password must be at least 8 characters long.");
    }

    setIsSaving(true);
    setMessage(null);
    try {
      await changeFirebasePassword(passwords.current, passwords.next);
      setPasswords(NO_PASSWORDS);
      setMessage({ type: "success", text: "Password changed." });
    } catch (err: unknown) {
      const text = err instanceof Error ? err.message : "Failed to update password.";
      fail(
        text.includes("auth/invalid-credential") || text.includes("auth/wrong-password")
          ? "Current password is incorrect."
          : text
      );
    } finally {
      setIsSaving(false);
    }
  };

  const saveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    setSavingDetails(true);
    setDetailsMessage(null);
    try {
      const res = await updateOwnProfile({ full_name: edit.name, phone_number: edit.phone });
      if (!res.success || !res.data) {
        setDetailsMessage({ type: "error", text: res.error || "Your details could not be saved." });
        return;
      }
      setProfile(res.data);
      setEdit(null);
      setDetailsMessage({ type: "success", text: "Your details were saved." });
      // Other screens ask for the new name and phone.
      forgetCurrentProfile();
      localStorage.setItem("cfss_user_name", res.data.full_name);
    } catch {
      setDetailsMessage({
        type: "error",
        text: "Could not reach the server. Check your connection and try again.",
      });
    } finally {
      setSavingDetails(false);
    }
  };

  const handleLogout = async () => {
    await signOutAndClearSession();
    router.push("/login");
  };

  const duties = SSE_DUTIES.filter((d) => profile?.sse_duties?.includes(d.value))
    .map((d) => d.label)
    .join(", ");
  const details: [string, string][] = profile
    ? [
        ["Email", profile.email],
        ["Role", ROLE_NAMES[profile.role]],
        ...(profile.role === "sse"
          ? [["Can change", duties || "Nothing (view only)"] as [string, string]]
          : []),
        ...(profile.club_name ? [["Club", profile.club_name] as [string, string]] : []),
        ["Phone", profile.phone_number || "Not added"],
        ...(profile.created_at
          ? [
              [
                "Joined",
                new Date(profile.created_at).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                }),
              ] as [string, string],
            ]
          : []),
      ]
    : [];

  return (
    <div className="mx-auto max-w-2xl space-y-6 pb-10">
      <header data-animate="rise">
        <h1 className="text-2xl font-bold text-stone-950">Your profile</h1>
        <p className="mt-1 text-sm text-stone-600">
          You can change your name, phone, picture and password. Your email, role
          and club are set by an Admin.
        </p>
      </header>

      <section data-animate="rise" className={`${cardClass} p-6`}>
        {!profile ? (
          loadError ? (
            <p role="alert" className="text-sm text-rose-800">
              {loadError}{" "}
              <Link href="/login" className="font-semibold underline underline-offset-2">
                Sign in again
              </Link>
            </p>
          ) : (
            <p role="status" className="text-sm text-stone-600">
              Loading...
            </p>
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-line bg-stone-100">
                {avatar ? (
                  <img src={avatar} alt="" className="h-full w-full object-cover" />
                ) : (
                  <UserIcon className="h-7 w-7 text-stone-500" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-48 flex-1">
                <h2 className="text-lg font-bold text-stone-950 break-words">
                  {profile.full_name}
                </h2>
                <p className="text-sm text-stone-600">
                  The picture is saved in this browser only.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!edit && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetailsMessage(null);
                      setEdit({ name: profile.full_name, phone: profile.phone_number ?? "" });
                    }}
                    className={secondaryButton}
                  >
                    Edit details
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={secondaryButton}
                >
                  Change picture
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarChange}
                className="hidden"
              />
            </div>

            {detailsMessage && (
              <p
                data-animate="notice"
                role={detailsMessage.type === "error" ? "alert" : "status"}
                className={`mt-4 rounded-xl border px-3 py-2 text-sm ${
                  detailsMessage.type === "error"
                    ? "border-rose-300 bg-rose-50 text-rose-900"
                    : "border-emerald-300 bg-emerald-50 text-emerald-900"
                }`}
              >
                {detailsMessage.text}
              </p>
            )}
            {edit && (
              <form
                onSubmit={saveDetails}
                className="mt-4 grid gap-3 border-t border-stone-200 pt-4 sm:grid-cols-2"
              >
                <label className="block">
                  <span className="mb-1 block text-sm text-stone-700">Full name</span>
                  <input
                    required
                    autoFocus
                    maxLength={120}
                    autoComplete="name"
                    value={edit.name}
                    onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                    className={inputClass}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-sm text-stone-700">Phone (optional)</span>
                  <input
                    type="tel"
                    maxLength={40}
                    autoComplete="tel"
                    value={edit.phone}
                    onChange={(e) => setEdit({ ...edit, phone: e.target.value })}
                    className={inputClass}
                  />
                </label>
                <div className="flex gap-2 sm:col-span-2">
                  <button type="submit" disabled={savingDetails} className={primaryButton}>
                    {savingDetails ? "Saving..." : "Save details"}
                  </button>
                  <button
                    type="button"
                    disabled={savingDetails}
                    onClick={() => {
                      setEdit(null);
                      setDetailsMessage(null);
                    }}
                    className={secondaryButton}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <dl className="mt-4 divide-y divide-stone-200 border-t border-stone-200 text-sm">
              {details.map(([label, value]) => (
                <div key={label} className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
                  <dt className="text-stone-600">{label}</dt>
                  <dd className="text-stone-950 break-words">{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </section>

      <section data-animate="rise" className={`${cardClass} p-6`}>
        <h2 className="text-lg font-bold text-stone-950">Change password</h2>
        {message && (
          <p
            data-animate="notice"
            role={message.type === "error" ? "alert" : "status"}
            className={`mt-3 rounded-xl border px-3 py-2 text-sm ${
              message.type === "error"
                ? "border-rose-300 bg-rose-50 text-rose-900"
                : "border-emerald-300 bg-emerald-50 text-emerald-900"
            }`}
          >
            {message.text}
          </p>
        )}
        <form onSubmit={handlePasswordSubmit} className="mt-3 max-w-sm space-y-3">
          {PASSWORD_FIELDS.map((field) => (
            <label key={field.key} className="block">
              <span className="mb-1 block text-sm text-stone-700">{field.label}</span>
              <input
                type={showPasswords ? "text" : "password"}
                autoComplete={field.autoComplete}
                value={passwords[field.key]}
                onChange={(e) =>
                  setPasswords((prev) => ({ ...prev, [field.key]: e.target.value }))
                }
                className={inputClass}
              />
            </label>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={() => setShowPasswords((shown) => !shown)}
              className="inline-flex items-center gap-2 text-sm text-stone-700 cursor-pointer"
            >
              {showPasswords ? (
                <EyeSlashIcon className="h-4 w-4" aria-hidden="true" />
              ) : (
                <EyeIcon className="h-4 w-4" aria-hidden="true" />
              )}
              {showPasswords ? "Hide passwords" : "Show passwords"}
            </button>
            <button type="submit" disabled={isSaving} className={primaryButton}>
              {isSaving ? "Saving..." : "Change password"}
            </button>
          </div>
        </form>
      </section>

      <button type="button" onClick={handleLogout} className={secondaryButton}>
        Log out
      </button>
    </div>
  );
}

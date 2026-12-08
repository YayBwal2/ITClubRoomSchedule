"use client";

import { useCallback, useState } from "react";
import { grantUserAccess } from "@/actions/admin";
import {
  adminDismissPasswordReset,
  adminSetTemporaryPassword,
  getPasswordResetRequests,
} from "@/actions/passwords";
import { formatDate } from "@/lib/format";
import { formatClock } from "@/lib/day-timeline";
import {
  adminSetClubName,
  adminSetSseDuties,
  adminUpdateUserRole,
  getProfiles,
} from "@/actions/profiles";
import { SSE_DUTIES } from "@/lib/permissions";
import { PasswordResetRequest, Profile, SseDuty, UserRole } from "@/types/database";
import {
  DataState,
  Field,
  ManageShell,
  cardClass,
  cell,
  headCell,
  inputClass,
  primaryButton,
  secondaryButton,
  smallButton,
  useAction,
  useCurrentUser,
  useServerData,
} from "@/components/manage/shared";
import { confirmAction } from "@/components/ConfirmDialog";
import { badge } from "@/lib/ui";

const ROLES: { value: UserRole; label: string }[] = [
  { value: "coordinator", label: "Coordinator" },
  { value: "sse", label: "SSE" },
  { value: "admin", label: "Admin" },
];

const EMPTY_FORM = {
  email: "",
  full_name: "",
  role: "coordinator" as UserRole,
  club_name: "",
  temporary_password: "",
};

/** Easy to read aloud and type: no 0/O, 1/l/I. */
function makeTemporaryPassword(): string {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = Array.from(bytes, (b) => letters[b % letters.length]);
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8)].map((c) => c.join("")).join("-");
}

/** "6 Dec 2026, 1:41 AM", in Yangon time like the rest of the app */
function askedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const [hour, minute] = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Yangon",
  })
    .format(date)
    .split(":")
    .map(Number);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Yangon" }).format(date);
  return `${formatDate(day)}, ${formatClock(hour * 60 + minute)}`;
}

/** Type or make a temporary password, then save it. It stays visible so it can be written down. */
function TemporaryPasswordForm({
  name,
  busy,
  onSave,
  onCancel,
}: {
  name: string;
  busy: boolean;
  onSave: (password: string) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState(makeTemporaryPassword);
  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(password);
      }}
    >
      <label className="text-sm text-stone-700">
        <span className="mb-1 block">Temporary password for {name}</span>
        <input
          required
          minLength={8}
          maxLength={128}
          autoComplete="off"
          spellCheck={false}
          className={`${inputClass} !w-52 font-mono`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <button type="button" onClick={() => setPassword(makeTemporaryPassword())} className={smallButton}>
        New one
      </button>
      <button type="submit" disabled={busy} className={primaryButton}>
        {busy ? "Saving..." : "Save"}
      </button>
      <button type="button" onClick={onCancel} className={secondaryButton}>
        Cancel
      </button>
    </form>
  );
}

export default function UsersManager() {
  const profiles = useServerData(getProfiles);
  const { user, isAdmin } = useCurrentUser();
  // Only Admins may see password requests; others never ask for them.
  const loadRequests = useCallback(
    () =>
      isAdmin
        ? getPasswordResetRequests()
        : Promise.resolve({ data: [] as PasswordResetRequest[], error: null }),
    [isAdmin]
  );
  const requests = useServerData(loadRequests);
  const { reload: reloadProfiles } = profiles;
  const { reload: reloadRequests } = requests;
  const reloadAll = useCallback(() => {
    reloadProfiles();
    reloadRequests();
  }, [reloadProfiles, reloadRequests]);
  const { busy, notice, run } = useAction(reloadAll);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showPassword, setShowPassword] = useState(false);
  // The account whose club is being changed, and the new name.
  const [clubEdit, setClubEdit] = useState<{ id: string; value: string } | null>(null);
  // Where a temporary password is being typed: "request:<id>" or "user:<id>".
  const [resetFor, setResetFor] = useState<string | null>(null);

  const saveTemporaryPassword = async (id: string, name: string, password: string) => {
    const saved = await run(
      () => adminSetTemporaryPassword(id, password),
      () =>
        `Temporary password for ${name}: ${password}. Give it to them in person. They will choose their own when they sign in.`
    );
    if (saved) setResetFor(null);
  };

  const dismissRequest = async (request: PasswordResetRequest) => {
    const yes = await confirmAction({
      title: `Remove ${request.full_name}'s request?`,
      text: "Their password stays the same. They can ask again on the sign-in page.",
      action: "Remove request",
    });
    if (!yes) return;
    void run(
      () => adminDismissPasswordReset(request.id),
      () => `${request.full_name}'s request was removed.`
    );
  };

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    const saved = await run(
      () => grantUserAccess(form),
      (res) =>
        res.created
          ? `Account created for ${form.email}. Give them the temporary password in person; they will choose their own when they first sign in.`
          : `${form.email} can now sign in.`
    );
    if (saved) {
      setForm(EMPTY_FORM);
      setShowPassword(false);
    }
  };

  const saveClub = async (profile: Profile) => {
    if (!clubEdit) return;
    const saved = await run(
      () => adminSetClubName(profile.id, clubEdit.value),
      () => `${profile.full_name}'s club was saved.`
    );
    if (saved) setClubEdit(null);
  };

  const changeRole = async (profile: Profile, role: UserRole) => {
    const name = ROLES.find((r) => r.value === role)?.label ?? role;
    const yes = await confirmAction({
      title: `Make ${profile.full_name} ${/^[AS]/.test(name) ? "an" : "a"} ${name}?`,
      text: "This changes what they can see and do straight away.",
      action: "Change role",
      danger: role === "admin",
    });
    if (!yes) return;
    void run(
      () => adminUpdateUserRole(profile.id, role),
      () => `${profile.full_name}'s role was changed.`
    );
  };

  const toggleDuty = (profile: Profile, duty: SseDuty, on: boolean) => {
    const duties = (profile.sse_duties ?? []).filter((d) => d !== duty);
    void run(
      () => adminSetSseDuties(profile.id, on ? [...duties, duty] : duties),
      () => `${profile.full_name}'s duties were saved.`
    );
  };

  const toggleActive = async (profile: Profile) => {
    const activate = profile.is_active === false;
    if (!activate) {
      const yes = await confirmAction({
        title: `Deactivate ${profile.full_name}?`,
        text: "They can no longer sign in or use the app. You can activate them again later.",
        action: "Deactivate",
        danger: true,
      });
      if (!yes) return;
    }
    void run(
      () => adminUpdateUserRole(profile.id, profile.role, activate),
      () => `${profile.full_name} was ${activate ? "activated" : "deactivated"}.`
    );
  };

  return (
    <ManageShell
      title="Users and access"
      description="Who can sign in, and what they can do."
      notice={notice}
    >
      {isAdmin && (
        <form onSubmit={handleGrant} className={`${cardClass} p-6 space-y-3`}>
          <h2 className="font-semibold text-stone-900">Add a user</h2>
          <p className="text-sm text-stone-600">
            For a new person, enter a temporary password: their sign-in account is created and you
            give them the password in person. They choose their own when they first sign in. If the email already
            has a sign-in account, leave the password empty to give it access. Each club has one
            coordinator account.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <Field label="Account email">
              <input
                required
                type="email"
                className={inputClass}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </Field>
            <Field label="Full name">
              <input
                required
                maxLength={120}
                className={inputClass}
                value={form.full_name}
                onChange={(e) => setForm({ ...form, full_name: e.target.value })}
              />
            </Field>
            <Field label="Role">
              <select
                className={inputClass}
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
              >
                {ROLES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={form.role === "coordinator" ? "Club" : "Club (optional)"}>
              <input
                required={form.role === "coordinator"}
                maxLength={120}
                className={inputClass}
                value={form.club_name}
                onChange={(e) => setForm({ ...form, club_name: e.target.value })}
              />
            </Field>
            <Field label="Temporary password (new accounts)">
              <input
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                className={inputClass}
                value={form.temporary_password}
                onChange={(e) => setForm({ ...form, temporary_password: e.target.value })}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy
                ? "Saving..."
                : form.temporary_password
                  ? "Create account"
                  : "Give access"}
            </button>
            <label className="flex items-center gap-2 text-sm text-stone-700">
              <input
                type="checkbox"
                checked={showPassword}
                onChange={(e) => setShowPassword(e.target.checked)}
              />
              Show password
            </label>
          </div>
        </form>
      )}

      {isAdmin && requests.data && requests.data.length > 0 && (
        <section data-animate="rise" className={`${cardClass} space-y-3 border-amber-300 bg-amber-50/40 p-6`}>
          <h2 className="font-semibold text-stone-900">
            Password requests{" "}
            <span className={badge("butter")}>{requests.data.length}</span>
          </h2>
          <p className="text-sm text-stone-600">
            These people pressed &ldquo;Forgot password?&rdquo; on the sign-in page. Make sure it is
            really them, then give the temporary password in person, or by a phone number you
            already know. Never send it to contact details from a request. They choose their own
            password when they sign in.
          </p>
          <ul className="divide-y divide-amber-200">
            {requests.data.map((request) => (
              <li key={request.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-stone-900">{request.full_name}</div>
                    <div className="text-sm text-stone-600">
                      {request.email}
                      {request.club_name ? ` · ${request.club_name}` : ""}
                    </div>
                    <div className="text-xs text-stone-500">
                      Asked {askedAt(request.last_requested_at)}
                      {request.times > 1 ? ` · ${request.times} times` : ""}
                    </div>
                  </div>
                  {resetFor !== `request:${request.id}` && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setResetFor(`request:${request.id}`)}
                        className={primaryButton}
                      >
                        Set temporary password
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => dismissRequest(request)}
                        className={secondaryButton}
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                </div>
                {resetFor === `request:${request.id}` && (
                  <TemporaryPasswordForm
                    name={request.full_name}
                    busy={busy}
                    onSave={(password) => saveTemporaryPassword(request.id, request.full_name, password)}
                    onCancel={() => setResetFor(null)}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={`${cardClass} overflow-x-auto`}>
        <table className="stack-table w-full text-sm">
          <thead className="border-b border-line text-stone-700">
            <tr>
              <th className={headCell}>User</th>
              <th className={headCell}>Club</th>
              <th className={headCell}>Role</th>
              <th className={headCell}>Status</th>
              {isAdmin && <th className={headCell}>Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-200">
            {profiles.data?.map((profile) => {
              const active = profile.is_active !== false;
              const self = profile.id === user?.id;
              return (
                <tr key={profile.id} data-animate="row">
                  <td className={cell}>
                    <div className="font-semibold text-stone-900">
                      {profile.full_name}
                      {self ? " (you)" : ""}
                    </div>
                    <div className="text-stone-500">{profile.email}</div>
                  </td>
                  <td data-label="Club" className={cell}>
                    {clubEdit?.id === profile.id ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          aria-label={`Club for ${profile.full_name}`}
                          maxLength={120}
                          className={`${inputClass} !w-44`}
                          value={clubEdit.value}
                          onChange={(e) => setClubEdit({ id: profile.id, value: e.target.value })}
                        />
                        <button type="button" disabled={busy} onClick={() => saveClub(profile)} className={primaryButton}>
                          Save
                        </button>
                        <button type="button" onClick={() => setClubEdit(null)} className={secondaryButton}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{profile.club_name || "-"}</span>
                        {isAdmin && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setClubEdit({ id: profile.id, value: profile.club_name ?? "" })}
                            className="text-sm text-stone-700 underline underline-offset-2 cursor-pointer"
                          >
                            Change
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                  <td data-label="Role" className={cell}>
                    {isAdmin ? (
                      <select
                        aria-label={`Role for ${profile.full_name}`}
                        className={inputClass}
                        disabled={busy || self}
                        value={profile.role}
                        onChange={(e) => changeRole(profile, e.target.value as UserRole)}
                      >
                        {ROLES.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      ROLES.find((r) => r.value === profile.role)?.label
                    )}
                    {profile.role === "sse" && (
                      <fieldset className="mt-2 space-y-1">
                        <legend className="sr-only">Duties for {profile.full_name}</legend>
                        {SSE_DUTIES.map((duty) => (
                          <label key={duty.value} className="flex items-center gap-2 font-medium text-stone-700">
                            <input
                              type="checkbox"
                              disabled={!isAdmin || busy}
                              checked={Boolean(profile.sse_duties?.includes(duty.value))}
                              onChange={(e) => toggleDuty(profile, duty.value, e.target.checked)}
                            />
                            {duty.label}
                          </label>
                        ))}
                        {!profile.sse_duties?.length && (
                          <p className="text-stone-500">View only</p>
                        )}
                      </fieldset>
                    )}
                  </td>
                  <td data-label="Status" className={cell}>
                    <div className="flex flex-wrap gap-1">
                      <span className={badge(active ? "mint" : "rose")}>
                        {active ? "Active" : "Deactivated"}
                      </span>
                      {profile.must_change_password && (
                        <span className={badge("butter")}>Temporary password</span>
                      )}
                    </div>
                  </td>
                  {isAdmin && (
                    <td className={cell}>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy || self || !active}
                          onClick={() => setResetFor(`user:${profile.id}`)}
                          className={smallButton}
                          title={self ? "Change your own password on your Profile page" : undefined}
                        >
                          Reset password
                        </button>
                        <button
                          type="button"
                          disabled={busy || self}
                          onClick={() => toggleActive(profile)}
                          className={smallButton}
                        >
                          {active ? "Deactivate" : "Activate"}
                        </button>
                      </div>
                      {resetFor === `user:${profile.id}` && (
                        <TemporaryPasswordForm
                          name={profile.full_name}
                          busy={busy}
                          onSave={(password) => saveTemporaryPassword(profile.id, profile.full_name, password)}
                          onCancel={() => setResetFor(null)}
                        />
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        <DataState
          loading={profiles.loading}
          error={profiles.error}
          empty={profiles.data?.length === 0}
          emptyText="No users yet."
          onRetry={profiles.reload}
        />
      </div>
    </ManageShell>
  );
}

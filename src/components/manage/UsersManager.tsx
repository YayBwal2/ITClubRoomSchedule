"use client";

import { useState } from "react";
import { grantUserAccess } from "@/actions/admin";
import {
  adminSetClubName,
  adminSetSseDuties,
  adminUpdateUserRole,
  getProfiles,
} from "@/actions/profiles";
import { SSE_DUTIES } from "@/lib/permissions";
import { Profile, SseDuty, UserRole } from "@/types/database";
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
  useAction,
  useCurrentUser,
  useServerData,
} from "@/components/manage/shared";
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

export default function UsersManager() {
  const profiles = useServerData(getProfiles);
  const { user, isAdmin } = useCurrentUser();
  const { busy, notice, run } = useAction(profiles.reload);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showPassword, setShowPassword] = useState(false);
  // The account whose club is being changed, and the new name.
  const [clubEdit, setClubEdit] = useState<{ id: string; value: string } | null>(null);

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    const saved = await run(
      () => grantUserAccess(form),
      (res) =>
        res.created
          ? `Account created for ${form.email}. Give them the temporary password; they can change it on their Profile page.`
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

  const changeRole = (profile: Profile, role: UserRole) => {
    if (!window.confirm(`Change ${profile.full_name}'s role to ${role}?`)) return;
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

  const toggleActive = (profile: Profile) => {
    const activate = profile.is_active === false;
    if (!activate && !window.confirm(`Deactivate ${profile.full_name}? They will lose access.`)) return;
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
            give them the password. They can change it on their Profile page. If the email already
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
                    <span className={badge(active ? "mint" : "rose")}>
                      {active ? "Active" : "Deactivated"}
                    </span>
                  </td>
                  {isAdmin && (
                    <td className={cell}>
                      <button
                        type="button"
                        disabled={busy || self}
                        onClick={() => toggleActive(profile)}
                        className={secondaryButton}
                      >
                        {active ? "Deactivate" : "Activate"}
                      </button>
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

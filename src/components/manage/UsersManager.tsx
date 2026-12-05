"use client";

import { useState } from "react";
import { grantUserAccess } from "@/actions/admin";
import {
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
};

export default function UsersManager() {
  const profiles = useServerData(getProfiles);
  const { user, isAdmin } = useCurrentUser();
  const { busy, notice, run } = useAction(profiles.reload);
  const [form, setForm] = useState(EMPTY_FORM);

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    const saved = await run(
      () => grantUserAccess(form),
      () => `${form.email} can now sign in.`
    );
    if (saved) setForm(EMPTY_FORM);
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
          <p className="text-xs text-stone-500">
            First create the sign-in account in Firebase Authentication, then grant it access here.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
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
            <Field label="Club (optional)">
              <input
                maxLength={120}
                className={inputClass}
                value={form.club_name}
                onChange={(e) => setForm({ ...form, club_name: e.target.value })}
              />
            </Field>
          </div>
          <button type="submit" disabled={busy} className={primaryButton}>
            {busy ? "Saving..." : "Grant access"}
          </button>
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
                <tr key={profile.id}>
                  <td className={cell}>
                    <div className="font-semibold text-stone-900">
                      {profile.full_name}
                      {self ? " (you)" : ""}
                    </div>
                    <div className="text-stone-500">{profile.email}</div>
                  </td>
                  <td data-label="Club" className={cell}>{profile.club_name || "-"}</td>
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

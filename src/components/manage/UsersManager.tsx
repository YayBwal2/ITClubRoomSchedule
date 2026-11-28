"use client";

import { useState } from "react";
import { grantUserAccess } from "@/actions/admin";
import { adminUpdateUserRole, getProfiles } from "@/actions/profiles";
import { Profile, UserRole } from "@/types/database";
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

const ROLES: { value: UserRole; label: string }[] = [
  { value: "coordinator", label: "Coordinator" },
  { value: "sse", label: "SSE (view only)" },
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
      title="Users & Access"
      description="Who can sign in, and what they can do."
      notice={notice}
    >
      {isAdmin && (
        <form onSubmit={handleGrant} className={`${cardClass} p-5 space-y-3`}>
          <h2 className="font-black text-slate-900">Add a user</h2>
          <p className="text-xs text-slate-500">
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
            {busy ? "Saving..." : "Grant Access"}
          </button>
        </form>
      )}

      <div className={`${cardClass} overflow-x-auto`}>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 uppercase">
            <tr>
              <th className={headCell}>User</th>
              <th className={headCell}>Club</th>
              <th className={headCell}>Role</th>
              <th className={headCell}>Status</th>
              {isAdmin && <th className={headCell}>Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {profiles.data?.map((profile) => {
              const active = profile.is_active !== false;
              const self = profile.id === user?.id;
              return (
                <tr key={profile.id}>
                  <td className={cell}>
                    <div className="font-black text-slate-900">
                      {profile.full_name}
                      {self ? " (you)" : ""}
                    </div>
                    <div className="text-slate-500">{profile.email}</div>
                  </td>
                  <td className={cell}>{profile.club_name || "-"}</td>
                  <td className={cell}>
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
                  </td>
                  <td className={`${cell} font-black ${active ? "text-emerald-700" : "text-rose-700"}`}>
                    {active ? "Active" : "Deactivated"}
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

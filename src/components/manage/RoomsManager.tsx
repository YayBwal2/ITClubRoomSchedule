"use client";

import { useState } from "react";
import {
  createRoom,
  deleteRoom,
  getRoomDirectory,
  updateRoom,
} from "@/actions/rooms";
import { CAMPUSES_DATA } from "@/lib/constants";
import { Room } from "@/types/database";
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

const EMPTY_FORM = {
  name: "",
  campus: "",
  building: "",
  floor: "1",
  capacity: "30",
  has_projector: true,
  has_ac: true,
  has_whiteboard: true,
};

const FACILITIES = [
  { key: "has_projector", label: "Projector" },
  { key: "has_ac", label: "Air conditioning" },
  { key: "has_whiteboard", label: "Whiteboard" },
] as const;

export default function RoomsManager() {
  const rooms = useServerData(getRoomDirectory);
  const { isAdmin } = useCurrentUser();
  const { busy, notice, run } = useAction(rooms.reload);
  const [form, setForm] = useState(EMPTY_FORM);
  // null: form closed. "new": creating. Otherwise the room being edited.
  const [editing, setEditing] = useState<Room | "new" | null>(null);

  const openForm = (target: Room | "new") => {
    setEditing(target);
    setForm(
      target === "new"
        ? EMPTY_FORM
        : {
            ...target,
            floor: String(target.floor),
            capacity: String(target.capacity),
          }
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const fields = {
      name: form.name,
      campus: form.campus,
      building: form.building,
      floor: Number(form.floor),
      capacity: Number(form.capacity),
      has_projector: form.has_projector,
      has_ac: form.has_ac,
      has_whiteboard: form.has_whiteboard,
    };

    const saved =
      editing === "new"
        ? await run(
            () => createRoom({ ...fields, status: "active" }),
            () => `Room "${fields.name}" was created.`
          )
        : await run(
            () => updateRoom(editing.id, fields),
            (res) => describeUpdate(fields.name, res.affectedBookings)
          );
    if (saved) setEditing(null);
  };

  const toggleStatus = (room: Room) => {
    const closing = room.status === "active";
    if (
      closing &&
      !window.confirm(`Put "${room.name}" into maintenance? New bookings will be blocked.`)
    ) {
      return;
    }
    void run(
      () => updateRoom(room.id, { status: closing ? "maintenance" : "active" }),
      (res) => describeUpdate(room.name, res.affectedBookings)
    );
  };

  const handleDelete = (room: Room) => {
    if (!window.confirm(`Permanently delete "${room.name}" (${room.campus})?`)) {
      return;
    }
    void run(
      () => deleteRoom(room.id),
      () => `Room "${room.name}" was deleted.`
    );
  };

  return (
    <ManageShell
      title="Room Management"
      description="Classrooms and facilities across all campuses."
      notice={notice}
    >
      {isAdmin && !editing && (
        <button type="button" onClick={() => openForm("new")} className={primaryButton}>
          Add Room
        </button>
      )}

      {isAdmin && editing && (
        <form onSubmit={handleSubmit} className={`${cardClass} p-5 space-y-4`}>
          <h2 className="font-black text-slate-900">
            {editing === "new" ? "New room" : `Edit ${editing.name}`}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Room name">
              <input
                required
                maxLength={80}
                className={inputClass}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label="Campus">
              <input
                required
                maxLength={80}
                list="campus-names"
                className={inputClass}
                value={form.campus}
                onChange={(e) => setForm({ ...form, campus: e.target.value })}
              />
              <datalist id="campus-names">
                {CAMPUSES_DATA.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </Field>
            <Field label="Building">
              <input
                required
                maxLength={80}
                className={inputClass}
                value={form.building}
                onChange={(e) => setForm({ ...form, building: e.target.value })}
              />
            </Field>
            <Field label="Floor">
              <input
                required
                type="number"
                min={-5}
                max={100}
                className={inputClass}
                value={form.floor}
                onChange={(e) => setForm({ ...form, floor: e.target.value })}
              />
            </Field>
            <Field label="Capacity">
              <input
                required
                type="number"
                min={1}
                max={10000}
                className={inputClass}
                value={form.capacity}
                onChange={(e) => setForm({ ...form, capacity: e.target.value })}
              />
            </Field>
          </div>
          <div className="flex flex-wrap gap-4 text-xs font-bold text-slate-700">
            {FACILITIES.map(({ key, label }) => (
              <label key={key} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={form[key]}
                  onChange={(e) => setForm({ ...form, [key]: e.target.checked })}
                />
                {label}
              </label>
            ))}
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? "Saving..." : "Save Room"}
            </button>
            <button type="button" onClick={() => setEditing(null)} className={secondaryButton}>
              Close
            </button>
          </div>
        </form>
      )}

      <div className={`${cardClass} overflow-x-auto`}>
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 uppercase">
            <tr>
              <th className={headCell}>Room</th>
              <th className={headCell}>Location</th>
              <th className={headCell}>Capacity</th>
              <th className={headCell}>Facilities</th>
              <th className={headCell}>Status</th>
              {isAdmin && <th className={headCell}>Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rooms.data?.map((room) => (
              <tr key={room.id}>
                <td className={`${cell} font-black text-slate-900`}>{room.name}</td>
                <td className={cell}>
                  {room.campus}
                  <div className="text-slate-400">
                    {room.building}, floor {room.floor}
                  </div>
                </td>
                <td className={cell}>{room.capacity}</td>
                <td className={cell}>
                  {FACILITIES.filter(({ key }) => room[key])
                    .map(({ label }) => label)
                    .join(", ") || "None"}
                </td>
                <td
                  className={`${cell} font-black ${
                    room.status === "active" ? "text-emerald-700" : "text-amber-700"
                  }`}
                >
                  {room.status === "active" ? "Active" : "Maintenance"}
                </td>
                {isAdmin && (
                  <td className={cell}>
                    <div className="flex flex-wrap gap-1.5">
                      <button type="button" disabled={busy} onClick={() => openForm(room)} className={secondaryButton}>
                        Edit
                      </button>
                      <button type="button" disabled={busy} onClick={() => toggleStatus(room)} className={secondaryButton}>
                        {room.status === "active" ? "Maintenance" : "Reopen"}
                      </button>
                      <button type="button" disabled={busy} onClick={() => handleDelete(room)} className={secondaryButton}>
                        Delete
                      </button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <DataState
          loading={rooms.loading}
          error={rooms.error}
          empty={rooms.data?.length === 0}
          emptyText="No rooms yet."
          onRetry={rooms.reload}
        />
      </div>
    </ManageShell>
  );
}

function describeUpdate(
  name: string,
  affected: { title: string; activity_date: string }[] = []
): string {
  const saved = `Room "${name}" was updated.`;
  if (affected.length === 0) return saved;
  const list = affected.map((p) => `${p.title} (${p.activity_date})`).join(", ");
  return `${saved} These upcoming bookings no longer fit and were not cancelled: ${list}.`;
}

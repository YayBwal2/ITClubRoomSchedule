"use client";

import { formatDate } from "@/lib/format";
import { useState } from "react";
import {
  createRoom,
  deleteRoom,
  getRoomDirectory,
  updateRoom,
} from "@/actions/rooms";
import { getCampusTabs } from "@/lib/constants";
import {
  BUILT_IN_FACILITIES,
  MAX_FACILITY_LENGTH,
  cleanFacilities,
  facilityKey,
  facilityNames,
} from "@/lib/facilities";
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
  smallButton,
  useAction,
  useCurrentUser,
  useServerData,
} from "@/components/manage/shared";
import { confirmAction } from "@/components/ConfirmDialog";
import { badge } from "@/lib/ui";

const EMPTY_FORM = {
  name: "",
  campus: "",
  building: "",
  floor: "1",
  capacity: "30",
  has_projector: true,
  has_ac: true,
  has_whiteboard: true,
  other_facilities: [] as string[],
};

export default function RoomsManager() {
  const rooms = useServerData(getRoomDirectory);
  const { isAdmin } = useCurrentUser();
  const { busy, notice, run } = useAction(rooms.reload);
  const [form, setForm] = useState(EMPTY_FORM);
  // null: form closed. "new": creating. Otherwise the room being edited.
  const [editing, setEditing] = useState<Room | "new" | null>(null);
  // Facilities typed in this form, so one can be unticked and ticked again.
  const [typedFacilities, setTypedFacilities] = useState<string[]>([]);
  const [newFacility, setNewFacility] = useState("");
  const [search, setSearch] = useState("");
  const [campusFilter, setCampusFilter] = useState("");

  const openForm = (target: Room | "new") => {
    setEditing(target);
    setTypedFacilities([]);
    setNewFacility("");
    setForm(
      target === "new"
        ? EMPTY_FORM
        : {
            ...target,
            floor: String(target.floor),
            capacity: String(target.capacity),
            other_facilities: target.other_facilities ?? [],
          }
    );
  };

  // Extra facilities to offer: every one used on any room, plus those just typed.
  const usedFacilities = cleanFacilities(
    (rooms.data ?? []).flatMap((r) => r.other_facilities ?? [])
  ).sort((a, b) => a.localeCompare(b));
  const extraFacilities = cleanFacilities([
    ...form.other_facilities,
    ...usedFacilities,
    ...typedFacilities,
  ]).sort((a, b) => a.localeCompare(b));
  const hasExtra = (name: string) =>
    form.other_facilities.some((f) => facilityKey(f) === facilityKey(name));

  /** The form with the typed facilities ticked. Several may be separated by commas. */
  const withTyped = () => {
    const names = newFacility.split(",").filter((name) => name.trim());
    const next = { ...form };
    for (const name of names) {
      const builtIn = BUILT_IN_FACILITIES.find((f) => facilityKey(f.label) === facilityKey(name));
      if (builtIn) next[builtIn.key] = true;
    }
    // A facility already in use keeps the spelling it has on other rooms.
    const spelled = names.map(
      (name) => extraFacilities.find((f) => facilityKey(f) === facilityKey(name)) ?? name
    );
    next.other_facilities = cleanFacilities([...form.other_facilities, ...spelled]);
    return next;
  };

  const addFacility = () => {
    const next = withTyped();
    setForm(next);
    setTypedFacilities([...typedFacilities, ...next.other_facilities]);
    setNewFacility("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    // A name typed but not yet added still counts.
    const facilities = withTyped();
    const fields = {
      name: form.name,
      campus: form.campus,
      building: form.building,
      floor: Number(form.floor),
      capacity: Number(form.capacity),
      has_projector: facilities.has_projector,
      has_ac: facilities.has_ac,
      has_whiteboard: facilities.has_whiteboard,
      other_facilities: facilities.other_facilities,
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

  const toggleStatus = async (room: Room) => {
    const closing = room.status === "active";
    if (closing) {
      const yes = await confirmAction({
        title: `Put ${room.name} into maintenance?`,
        text: `${room.campus}. Nobody can book it until you reopen it.`,
        action: "Start maintenance",
        danger: true,
      });
      if (!yes) return;
    }
    void run(
      () => updateRoom(room.id, { status: closing ? "maintenance" : "active" }),
      (res) => describeUpdate(room.name, res.affectedBookings)
    );
  };

  const handleDelete = async (room: Room) => {
    const yes = await confirmAction({
      title: `Delete ${room.name}?`,
      text: `${room.campus}, ${room.building}, floor ${room.floor}. This cannot be undone.`,
      action: "Delete room",
      danger: true,
    });
    if (!yes) return;
    void run(
      () => deleteRoom(room.id),
      () => `Room "${room.name}" was deleted.`
    );
  };

  // Rooms grouped by campus, in natural order ("Room 2" before "Room 10").
  const roomCampuses = [...new Set(rooms.data?.map((r) => r.campus) ?? [])].sort();
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const campusGroups = roomCampuses
    .filter((campus) => !campusFilter || campus === campusFilter)
    .map((campus) => ({
      campus,
      list: (rooms.data ?? [])
        .filter((r) => r.campus === campus)
        .filter((r) => {
          const text = `${r.name} ${r.building} floor ${r.floor} ${facilityNames(r).join(" ")}`.toLowerCase();
          return words.every((word) => text.includes(word));
        })
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    }))
    .filter((group) => group.list.length > 0);

  return (
    <ManageShell
      title="Rooms"
      description="Classrooms and facilities across all campuses."
      notice={notice}
    >
      <div className="flex flex-wrap items-center gap-3">
        {isAdmin && !editing && (
          <button type="button" onClick={() => openForm("new")} className={primaryButton}>
            Add room
          </button>
        )}
        <select
          aria-label="Filter by campus"
          className={`${inputClass} !w-auto`}
          value={campusFilter}
          onChange={(e) => setCampusFilter(e.target.value)}
        >
          <option value="">All campuses</option>
          {roomCampuses.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <input
          type="search"
          aria-label="Search rooms"
          placeholder="Search rooms"
          className={`${inputClass} !w-64 max-w-full`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {isAdmin && editing && (
        <form onSubmit={handleSubmit} className={`${cardClass} p-6 space-y-4`}>
          <h2 className="font-semibold text-stone-900">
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
                {getCampusTabs(rooms.data ?? []).map((c) => (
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
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-semibold text-stone-900">Facilities</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-stone-700">
              {BUILT_IN_FACILITIES.map(({ key, label }) => (
                <label key={key} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={form[key]}
                    onChange={(e) => setForm({ ...form, [key]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
              {extraFacilities.map((name) => (
                <label key={facilityKey(name)} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={hasExtra(name)}
                    onChange={(e) => {
                      setTypedFacilities([...typedFacilities, name]);
                      setForm({
                        ...form,
                        other_facilities: e.target.checked
                          ? [...form.other_facilities, name]
                          : form.other_facilities.filter((f) => facilityKey(f) !== facilityKey(name)),
                      });
                    }}
                  />
                  {name}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Add another facility"
                placeholder="Add another, e.g. Sound system"
                maxLength={MAX_FACILITY_LENGTH * 3}
                className={`${inputClass} !w-72 max-w-full`}
                value={newFacility}
                onChange={(e) => setNewFacility(e.target.value)}
                onKeyDown={(e) => {
                  // Enter adds the facility instead of saving the whole room.
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addFacility();
                  }
                }}
              />
              <button
                type="button"
                disabled={!newFacility.trim()}
                onClick={addFacility}
                className={secondaryButton}
              >
                Add
              </button>
            </div>
          </fieldset>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={primaryButton}>
              {busy ? "Saving..." : "Save room"}
            </button>
            <button type="button" onClick={() => setEditing(null)} className={secondaryButton}>
              Close
            </button>
          </div>
        </form>
      )}

      <div className={`${cardClass} overflow-x-auto`}>
        <table className="stack-table w-full text-sm">
          <thead className="border-b border-line text-stone-700">
            <tr>
              <th className={headCell}>Room</th>
              <th className={headCell}>Seats</th>
              <th className={headCell}>Facilities</th>
              <th className={headCell}>Status</th>
              {isAdmin && <th className={headCell}>Actions</th>}
            </tr>
          </thead>
          {campusGroups.map(({ campus, list }) => (
            <tbody key={campus} className="divide-y divide-stone-200">
              <tr className="bg-stone-50">
                <th colSpan={isAdmin ? 5 : 4} scope="colgroup" className="px-4 py-2 text-left text-sm font-semibold text-stone-950">
                  {campus}
                  <span className="ml-2 font-normal text-stone-500">
                    {list.length} {list.length === 1 ? "room" : "rooms"}
                    {list.some((r) => r.status !== "active") &&
                      ` · ${list.filter((r) => r.status !== "active").length} under maintenance`}
                  </span>
                </th>
              </tr>
              {list.map((room) => (
                <tr key={room.id} data-animate="row">
                  <td className={cell}>
                    <div className="font-semibold text-stone-950">{room.name}</div>
                    <div className="text-sm text-stone-600">
                      {[room.building !== room.campus ? room.building : "", `Floor ${room.floor}`]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </td>
                  <td data-label="Seats" className={`${cell} whitespace-nowrap`}>
                    {room.capacity} seats
                  </td>
                  <td data-label="Facilities" className={cell}>
                    <div className="flex flex-wrap gap-1">
                      {facilityNames(room).map((label) => (
                        <span key={label} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">
                          {label}
                        </span>
                      ))}
                      {facilityNames(room).length === 0 && (
                        <span className="text-sm text-stone-500">None listed</span>
                      )}
                    </div>
                  </td>
                  <td data-label="Status" className={cell}>
                    <span className={badge(room.status === "active" ? "mint" : "butter")}>
                      {room.status === "active" ? "Active" : "Maintenance"}
                    </span>
                  </td>
                  {isAdmin && (
                    <td className={cell}>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" disabled={busy} onClick={() => openForm(room)} className={smallButton}>
                          Edit
                        </button>
                        <button type="button" disabled={busy} onClick={() => toggleStatus(room)} className={smallButton}>
                          {room.status === "active" ? "Maintenance" : "Reopen"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDelete(room)}
                          className={`${smallButton} !text-rose-700 hover:!bg-rose-50`}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        <DataState
          loading={rooms.loading}
          error={rooms.error}
          empty={rooms.data !== null && campusGroups.length === 0}
          emptyText={rooms.data?.length ? "No rooms match." : "No rooms yet."}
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
  const list = affected.map((p) => `${p.title} (${formatDate(p.activity_date)})`).join(", ");
  return `${saved} These upcoming bookings no longer fit and were not cancelled: ${list}.`;
}

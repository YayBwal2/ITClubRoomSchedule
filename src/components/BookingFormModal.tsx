"use client";

import React, { useState, useMemo, useEffect } from "react";
import { formatDate, formatTimeRange } from "@/lib/format";
import {
  ArrowRightIcon,
  BuildingsIcon,
  CalendarBlankIcon,
  CheckCircleIcon,
  ClockIcon,
  InfoIcon,
  PackageIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
  SparkleIcon,
  TrashIcon,
  UsersIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  CAMPUSES_DATA,
  getCampusTabs,
} from "@/lib/constants";
import {
  getDayOfWeekFromDate,
  hasTimeOverlap,
  getTimeWindow,
  parseTimeToMinutes,
} from "@/lib/firebase/collections";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";
import {
  checkRoomAvailability,
  createActivityProposal,
  getDaySchedule,
  updateActivityProposal,
} from "@/actions/bookings";
import { loadCurrentProfile } from "@/lib/profile-cache";
import { getRooms } from "@/actions/rooms";
import {
  ActivityProposal,
  DaySchedule,
  Room,
  RoomAvailabilityResult,
} from "@/types/database";

const EQUIPMENT_PRESETS = [
  "Projector",
  "Wireless Microphone",
  "HDMI Adapter",
  "Extension Cord",
  "Audio Speakers",
  "Whiteboard Markers",
  "Extra Chairs",
  "Registration Table",
];

export interface BookingPrefillData {
  campus?: string;
  room_name?: string;
  activity_date?: string;
  start_minutes?: number;
  end_minutes?: number;
}

interface TimeParts {
  hour: string;
  minute: string;
  period: "AM" | "PM";
}

const MINUTE_OPTIONS = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

function minutesToTimeParts(mins: number, fallback: TimeParts): TimeParts {
  if (!Number.isFinite(mins) || mins < 0 || mins > 1440) return fallback;

  const totalHours = Math.floor(mins / 60);
  const minuteNum = mins % 60;
  const period: "AM" | "PM" = totalHours >= 12 && totalHours < 24 ? "PM" : "AM";
  let hour12 = totalHours % 12;
  if (hour12 === 0) hour12 = 12;

  // Classes end at times like 12:20, so minutes go in steps of five.
  const snappedMin = Math.min(55, Math.round(minuteNum / 5) * 5);

  return {
    hour: String(hour12).padStart(2, "0"),
    minute: String(snappedMin).padStart(2, "0"),
    period,
  };
}

function parseTimeToParts(timeStr: string, fallback: TimeParts): TimeParts {
  const mins = parseTimeToMinutes(timeStr);
  return minutesToTimeParts(mins, fallback);
}

function buildInitialFormState(
  editingProposal: ActivityProposal | null,
  prefillData: BookingPrefillData | null
) {
  if (!editingProposal) {
    const requested = CAMPUSES_DATA.find((c) => c.name === prefillData?.campus);
    const targetCampus =
      requested?.status === "coming_soon"
        ? "U Wisara"
        : prefillData?.campus || "U Wisara";
    const campusRooms =
      CAMPUSES_DATA.find((c) => c.name === targetCampus)?.rooms || [];
    const targetRoom =
      prefillData?.room_name ||
      campusRooms[0]?.name ||
      "Room 1";

    const startParts =
      prefillData?.start_minutes !== undefined
        ? minutesToTimeParts(prefillData.start_minutes, {
            hour: "09",
            minute: "00",
            period: "AM",
          })
        : { hour: "09", minute: "00", period: "AM" as const };
    const endParts =
      prefillData?.end_minutes !== undefined
        ? minutesToTimeParts(prefillData.end_minutes, {
            hour: "11",
            minute: "00",
            period: "AM",
          })
        : { hour: "11", minute: "00", period: "AM" as const };

    return {
      enableBudget: false,
      enableEquipmentNotes: false,
      selectedEquipment: [] as string[],
      formData: {
        title: "",
        club_name: "",
        description: "",
        // 0 shows as an empty box
        expected_attendees: 0,
        campus: targetCampus,
        room_name: targetRoom,
        activity_date: prefillData?.activity_date || "",
        start_hour: startParts.hour,
        start_minute: startParts.minute,
        start_period: startParts.period,
        end_hour: endParts.hour,
        end_minute: endParts.minute,
        end_period: endParts.period,
        expected_budget: "",
        budget_details: "",
        suppliers: [{ name: "", phone: "" }],
        organizer_name: "",
        organizer_role: "Club Coordinator",
        organizer_email: "",
        organizer_phone: "",
        additional_requests: "",
      },
    };
  }

  const startParts = parseTimeToParts(editingProposal.start_time, {
    hour: "09",
    minute: "00",
    period: "AM",
  });
  const endParts = parseTimeToParts(editingProposal.end_time, {
    hour: "11",
    minute: "00",
    period: "AM",
  });

  return {
    enableBudget: Boolean(
      editingProposal.expected_budget ||
        editingProposal.budget_details ||
        (editingProposal.suppliers && editingProposal.suppliers.length > 0)
    ),
    enableEquipmentNotes: Boolean(
      editingProposal.additional_requests ||
        (editingProposal.requested_equipment &&
          editingProposal.requested_equipment.length > 0)
    ),
    selectedEquipment: editingProposal.requested_equipment || [],
    formData: {
      title: editingProposal.title,
      club_name: editingProposal.club_name,
      description: editingProposal.description,
      expected_attendees: editingProposal.expected_attendees,
      campus: editingProposal.campus,
      room_name: editingProposal.room_name,
      activity_date: editingProposal.activity_date,
      start_hour: startParts.hour,
      start_minute: startParts.minute,
      start_period: startParts.period,
      end_hour: endParts.hour,
      end_minute: endParts.minute,
      end_period: endParts.period,
      expected_budget: editingProposal.expected_budget || "",
      budget_details: editingProposal.budget_details || "",
      suppliers:
        editingProposal.suppliers && editingProposal.suppliers.length > 0
          ? editingProposal.suppliers.map((s) => ({ ...s }))
          : [{ name: "", phone: "" }],
      organizer_name:
        editingProposal.organizer_name || editingProposal.coordinator_name || "",
      organizer_role: editingProposal.organizer_role || "Club Coordinator",
      organizer_email: editingProposal.organizer_email || "",
      organizer_phone: editingProposal.organizer_phone || "",
      additional_requests: editingProposal.additional_requests || "",
    },
  };
}

interface BookingFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmitSuccess?: (proposal: ActivityProposal) => void;
  editingProposal?: ActivityProposal | null;
  prefillData?: BookingPrefillData | null;
}

export default function BookingFormModal({
  isOpen,
  onClose,
  onSubmitSuccess,
  editingProposal = null,
  prefillData = null,
}: BookingFormModalProps) {
  if (!isOpen) return null;
  const modalKey =
    editingProposal?.id ??
    (prefillData
      ? `prefill-${prefillData.campus ?? ""}-${prefillData.room_name ?? ""}-${prefillData.activity_date ?? ""}-${prefillData.start_minutes ?? ""}-${prefillData.end_minutes ?? ""}`
      : "new");

  return (
    <BookingFormModalContent
      key={modalKey}
      onClose={onClose}
      onSubmitSuccess={onSubmitSuccess}
      editingProposal={editingProposal}
      prefillData={prefillData}
    />
  );
}

function BookingFormModalContent({
  onClose,
  onSubmitSuccess,
  editingProposal = null,
  prefillData = null,
}: Omit<BookingFormModalProps, "isOpen">) {
  const isEditing = Boolean(editingProposal);
  const initialState = useMemo(
    () => buildInitialFormState(editingProposal, prefillData),
    [editingProposal, prefillData]
  );

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [liveRooms, setLiveRooms] = useState<Room[]>([]);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [daySchedule, setDaySchedule] = useState<
    (DaySchedule & { date: string }) | null
  >(null);
  const [availabilityState, setAvailabilityState] = useState<{
    key: string;
    data: RoomAvailabilityResult;
  } | null>(null);
  const [checkingAvailability, setCheckingAvailability] = useState(false);

  const [enableBudget, setEnableBudget] = useState(initialState.enableBudget);
  const [enableEquipmentNotes, setEnableEquipmentNotes] = useState(
    initialState.enableEquipmentNotes
  );
  const [customEquipmentInput, setCustomEquipmentInput] = useState("");
  const [selectedEquipment, setSelectedEquipment] = useState<string[]>(
    initialState.selectedEquipment
  );
  const [formData, setFormData] = useState(initialState.formData);
  // A coordinator's own club (fixed), or null for Admins, who may name any club.
  const [lockedClub, setLockedClub] = useState<string | null>(null);

  // Load live rooms and profile defaults asynchronously
  useEffect(() => {
    let cancelled = false;

    Promise.all([getRooms(), loadCurrentProfile()]).then(([roomsRes, profileRes]) => {
      if (cancelled) return;
      // One account per club: a coordinator always requests for their own club.
      const account = profileRes.data;
      setLockedClub(account?.role === "coordinator" ? account.club_name?.trim() || "" : null);
      if (roomsRes.data) {
        setLiveRooms(roomsRes.data);
      } else {
        setRoomsError(roomsRes.error || "Rooms could not be loaded.");
      }
      if (!editingProposal) {
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Yangon",
        }).format(new Date());
        const p = profileRes.data;
        setFormData((prev) => ({
          ...prev,
          activity_date: prev.activity_date || today,
          club_name: p?.club_name || prev.club_name,
          organizer_name: prev.organizer_name || p?.full_name || "",
          organizer_email: prev.organizer_email || p?.email || "",
          organizer_phone: prev.organizer_phone || p?.phone_number || "",
        }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [editingProposal]);

  // Instant clash hints for the chosen day. The server check stays authoritative.
  const chosenDate = formData.activity_date;
  useEffect(() => {
    if (!chosenDate) return;
    let cancelled = false;

    getDaySchedule(chosenDate).then((res) => {
      if (!cancelled && res.data) {
        setDaySchedule({ ...res.data, date: chosenDate });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [chosenDate]);

  const formattedStartTime = `${formData.start_hour}:${formData.start_minute} ${formData.start_period}`;
  const formattedEndTime = `${formData.end_hour}:${formData.end_minute} ${formData.end_period}`;

  const startMinutes = useMemo(
    () => parseTimeToMinutes(formattedStartTime),
    [formattedStartTime]
  );
  const endMinutes = useMemo(
    () => parseTimeToMinutes(formattedEndTime),
    [formattedEndTime]
  );

  const availableRooms = useMemo(
    () => liveRooms.filter((r) => r.campus === formData.campus),
    [liveRooms, formData.campus]
  );

  // No fallback: never book a room other than the one shown as selected.
  const selectedRoom = useMemo(
    () => availableRooms.find((r) => r.name === formData.room_name),
    [availableRooms, formData.room_name]
  );

  const availabilityKey = `${selectedRoom?.id ?? ""}|${formData.activity_date}|${formattedStartTime}|${formattedEndTime}|${formData.expected_attendees}`;
  const canCheckAvailability = Boolean(
    selectedRoom?.id && formData.activity_date && endMinutes > startMinutes
  );
  const availability =
    canCheckAvailability && availabilityState?.key === availabilityKey
      ? availabilityState.data
      : null;

  // Live server-side room availability check (busy slots, pending warnings, alternatives)
  useEffect(() => {
    if (!canCheckAvailability || !selectedRoom?.id) {
      return;
    }

    let cancelled = false;
    const targetRoomId = selectedRoom.id;

    const timer = setTimeout(() => {
      setCheckingAvailability(true);
      checkRoomAvailability({
        room_id: targetRoomId,
        activity_date: formData.activity_date,
        start_time: formattedStartTime,
        end_time: formattedEndTime,
        exclude_proposal_id: editingProposal?.id,
        expected_attendees: Number(formData.expected_attendees) || 1,
      }).then((res) => {
        if (cancelled) return;
        setCheckingAvailability(false);
        if (res.data) {
          setAvailabilityState({ key: availabilityKey, data: res.data });
        }
      });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    canCheckAvailability,
    availabilityKey,
    selectedRoom?.id,
    formData.activity_date,
    formattedStartTime,
    formattedEndTime,
    formData.expected_attendees,
    editingProposal?.id,
  ]);

  // Immediate client-side + server-synced conflict status
  const conflictResult = useMemo(() => {
    if (!formData.room_name) return { hasConflict: false as const };

    if (endMinutes <= startMinutes) {
      return {
        hasConflict: true as const,
        message: "End time must be later than start time.",
      };
    }

    if (!selectedRoom) {
      return {
        hasConflict: true as const,
        message: roomsError ?? "Please select a room.",
      };
    }

    if (selectedRoom.status !== "active") {
      return {
        hasConflict: true as const,
        message: `Room "${selectedRoom.name}" is currently under maintenance.`,
      };
    }

    if (
      selectedRoom &&
      Number(formData.expected_attendees) > selectedRoom.capacity
    ) {
      return {
        hasConflict: true as const,
        message: `Room "${selectedRoom.name}" seats up to ${selectedRoom.capacity} people, which cannot fit ${formData.expected_attendees} attendees.`,
      };
    }

    if (availability && !availability.is_available && availability.conflict_reason) {
      return {
        hasConflict: true as const,
        message: availability.conflict_reason,
      };
    }

    const roomId = selectedRoom?.id;
    const isSameRoom = (
      itemRoomId: string,
      itemCampus: string,
      itemRoomName: string
    ) =>
      roomId
        ? itemRoomId === roomId
        : itemRoomName === formData.room_name && itemCampus === formData.campus;

    const day =
      daySchedule?.date === formData.activity_date ? daySchedule : null;
    // Saving a request again in its own slot is allowed.
    const keepsSlot =
      editingProposal != null &&
      editingProposal.room_id === roomId &&
      editingProposal.activity_date === formData.activity_date &&
      parseTimeToMinutes(editingProposal.start_time) === startMinutes &&
      parseTimeToMinutes(editingProposal.end_time) === endMinutes;
    const matchedProposal = day?.proposals.find((p) => {
      if (p.id === editingProposal?.id) return false;
      const holds =
        p.status === "approved" || (p.status === "pending" && !keepsSlot);
      if (!holds || p.activity_date !== formData.activity_date) return false;
      if (!isSameRoom(p.room_id, p.campus, p.room_name)) return false;
      const { start: pStart, end: pEnd } = getTimeWindow(p);
      return hasTimeOverlap(startMinutes, endMinutes, pStart, pEnd);
    });

    if (matchedProposal) {
      return {
        hasConflict: true as const,
        message:
          matchedProposal.status === "pending"
            ? `Room "${formData.room_name}" has already been requested from ${matchedProposal.start_time} to ${matchedProposal.end_time}.`
            : `Room "${formData.room_name}" is unavailable from ${matchedProposal.start_time} to ${matchedProposal.end_time}.`,
      };
    }

    const dayName = getDayOfWeekFromDate(formData.activity_date);
    const matchedSchedule = day?.classes.find((s) => {
      if (s.status === "cancelled") return false;
      if (!isSameRoom(s.room_id, s.campus, s.room_name)) return false;
      const matchesDay = s.date
        ? s.date === formData.activity_date
        : dayName === s.day_of_week;
      if (!matchesDay) return false;
      const { start: sStart, end: sEnd } = getTimeWindow(s);
      return hasTimeOverlap(startMinutes, endMinutes, sStart, sEnd);
    });

    if (matchedSchedule) {
      return {
        hasConflict: true as const,
        message: `Room "${formData.room_name}" is unavailable from ${matchedSchedule.start_time} to ${matchedSchedule.end_time}.`,
      };
    }

    return { hasConflict: false as const };
  }, [
    formData.campus,
    formData.room_name,
    formData.activity_date,
    formData.expected_attendees,
    startMinutes,
    endMinutes,
    selectedRoom,
    availability,
    daySchedule,
    roomsError,
    editingProposal,
  ]);

  const handleToggleEquipment = (item: string) => {
    setSelectedEquipment((prev) =>
      prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]
    );
  };

  const handleAddCustomEquipment = () => {
    const trimmed = customEquipmentInput.trim();
    if (!trimmed) return;
    if (!selectedEquipment.includes(trimmed)) {
      setSelectedEquipment((prev) => [...prev, trimmed]);
    }
    setCustomEquipmentInput("");
  };

  const handleAddSupplier = () => {
    setFormData({
      ...formData,
      suppliers: [...formData.suppliers, { name: "", phone: "" }],
    });
  };

  const handleRemoveSupplier = (index: number) => {
    setFormData({
      ...formData,
      suppliers: formData.suppliers.filter((_, i) => i !== index),
    });
  };

  const handleSupplierChange = (
    index: number,
    field: "name" | "phone",
    value: string
  ) => {
    const updated = [...formData.suppliers];
    updated[index][field] = value;
    setFormData({ ...formData, suppliers: updated });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (conflictResult.hasConflict) {
      setSubmitError(conflictResult.message);
      return;
    }

    if (!selectedRoom) {
      setSubmitError(roomsError ?? "Please select a room.");
      return;
    }
    setSubmitting(true);

    const payload = {
      coordinator_name: formData.organizer_name || "Club Coordinator",
      club_name: formData.club_name,
      title: formData.title,
      description: formData.description,
      expected_attendees: Number(formData.expected_attendees),
      campus: formData.campus,
      room_id: selectedRoom.id,
      room_name: selectedRoom.name,
      activity_date: formData.activity_date,
      start_time: formattedStartTime,
      end_time: formattedEndTime,
      start_minutes: startMinutes,
      end_minutes: endMinutes,
      expected_budget: enableBudget ? formData.expected_budget : undefined,
      budget_details: enableBudget ? formData.budget_details : undefined,
      suppliers: enableBudget
        ? formData.suppliers.filter((s) => s.name.trim() || s.phone.trim())
        : undefined,
      organizer_name: formData.organizer_name,
      organizer_role: formData.organizer_role,
      organizer_email: formData.organizer_email,
      organizer_phone: formData.organizer_phone,
      requested_equipment: enableEquipmentNotes ? selectedEquipment : undefined,
      additional_requests: enableEquipmentNotes
        ? formData.additional_requests
        : undefined,
    };

    try {
      const res = editingProposal
        ? await updateActivityProposal(editingProposal.id, payload)
        : await createActivityProposal(payload);

      if (!res.success || !res.data) {
        setSubmitError(
          res.error ||
            (editingProposal
              ? "Failed to update proposal."
              : "Failed to submit proposal.")
        );
        // Refresh availability in case another booking was approved concurrently
        if (selectedRoom?.id && formData.activity_date) {
          checkRoomAvailability({
            room_id: selectedRoom.id,
            activity_date: formData.activity_date,
            start_time: formattedStartTime,
            end_time: formattedEndTime,
            exclude_proposal_id: editingProposal?.id,
            expected_attendees: Number(formData.expected_attendees) || 1,
          }).then((avRes) => {
            if (avRes.data) {
              setAvailabilityState({ key: availabilityKey, data: avRes.data });
            }
          });
        }
        return;
      }

      notifyScheduleUpdated();
      if (onSubmitSuccess) {
        onSubmitSuccess(res.data);
      }
      onClose();
    } catch (err: unknown) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to submit proposal."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const customEquipmentItems = selectedEquipment.filter(
    (item) => !EQUIPMENT_PRESETS.includes(item)
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-6 overflow-y-auto">
      <div data-animate="modal" className="bg-white rounded-xl max-w-3xl w-full my-auto shadow-2xl border border-stone-200 relative overflow-hidden flex flex-col max-h-[92vh]">
        {/* Modal Top Header */}
        <div className="p-6 sm:p-6 border-b border-stone-100 flex items-center justify-between bg-stone-50/70 sticky top-0 z-10">
          <div>
            <h2 className="font-bold text-stone-950 text-lg">
              {isEditing ? "Edit your request" : "Event request form"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-stone-400 hover:text-stone-700 hover:bg-white rounded-xl transition-all cursor-pointer"
          >
            <XIcon className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <form
          onSubmit={handleSubmit}
          className="p-6 sm:p-8 overflow-y-auto space-y-6 flex-1"
        >
          {/* SECTION 1: Event Overview */}
          <div className="border-b border-line pb-6 space-y-4">
            <h3 className="text-base font-bold text-stone-950 flex items-center gap-2">
              <span className="tabular-nums text-stone-500">
                1.
              </span>
              <span>Event overview</span>
              <span className="text-[#DE0808] text-xs">*</span>
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Event title *
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  placeholder="e.g. Photography workshop"
                  value={formData.title}
                  onChange={(e) =>
                    setFormData({ ...formData, title: e.target.value })
                  }
                  className="w-full px-4 py-3 rounded-xl border border-line bg-white text-sm focus:ring-1 focus:ring-stone-900 focus:border-stone-900 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Club or society *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={lockedClub ?? formData.club_name}
                  readOnly={lockedClub !== null}
                  onChange={(e) =>
                    setFormData({ ...formData, club_name: e.target.value })
                  }
                  className="w-full px-4 py-3 rounded-xl border border-line bg-white text-sm focus:ring-1 focus:ring-stone-900 focus:border-stone-900 outline-none read-only:bg-stone-100 read-only:text-stone-700"
                />
                {lockedClub !== null && (
                  <p className="mt-1 text-xs text-stone-500">
                    {lockedClub
                      ? "Requests from this account are always for this club."
                      : "Your account has no club yet. Ask an Admin to set it."}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  What the event is for *
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  placeholder="Briefly describe the purpose of the activity..."
                  value={formData.description}
                  onChange={(e) =>
                    setFormData({ ...formData, description: e.target.value })
                  }
                  className="w-full px-4 py-3 rounded-xl border border-line bg-white text-sm focus:ring-1 focus:ring-stone-900 focus:border-stone-900 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Number of people *
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={formData.expected_attendees || ""}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      expected_attendees: Number(e.target.value),
                    })
                  }
                  className="w-full px-4 py-3 rounded-xl border border-line bg-white text-sm focus:ring-1 focus:ring-stone-900 focus:border-stone-900 outline-none"
                />
              </div>
            </div>
          </div>

          {/* SECTION 2: Booking Slot Selection */}
          <div className="border-b border-line pb-6 space-y-4">
            <h3 className="text-base font-bold text-stone-950 flex items-center gap-2">
              <span className="tabular-nums text-stone-500">
                2.
              </span>
              <span>Room and time</span>
              <span className="text-[#DE0808] text-xs">*</span>
            </h3>

            {/* Campus Choice */}
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-2">
                Select campus
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {getCampusTabs(liveRooms).map((campus) => {
                  const isSelected = formData.campus === campus.name;
                  const isComingSoon = campus.status === "coming_soon";

                  return (
                    <button
                      key={campus.id}
                      type="button"
                      disabled={isComingSoon}
                      onClick={() => {
                        if (!isComingSoon) {
                          const campusLiveRooms = liveRooms.filter(
                            (r) => r.campus === campus.name
                          );
                          const firstRoom = campusLiveRooms[0]?.name || "";
                          setFormData({
                            ...formData,
                            campus: campus.name,
                            room_name: firstRoom,
                          });
                        }
                      }}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        isComingSoon
                          ? "bg-stone-100 text-stone-400 cursor-not-allowed border-stone-200"
                          : isSelected
                          ? "bg-brand-soft border-brand-ink ring-1 ring-brand-ink text-brand-ink cursor-pointer"
                          : "bg-white border-stone-200 text-stone-700 hover:bg-stone-50 cursor-pointer"
                      }`}
                    >
                      <div className="flex items-center gap-2 font-medium text-xs">
                        <BuildingsIcon
                          className={`w-3.5 h-3.5 ${
                            isSelected ? "text-brand-ink" : "text-stone-400"
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{campus.name}</span>
                      </div>
                      {isComingSoon && (
                        <span className="text-xs text-amber-600 font-medium block mt-0.5">
                          Coming soon
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Room Choice with Capacity & Status */}
            <div>
              <label className="block text-xs font-medium text-stone-700 mb-2">
                Select Room ({formData.campus})
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {availableRooms.map((room) => {
                  const isRoomSelected = formData.room_name === room.name;
                  const isMaintenance = room.status === "maintenance";
                  const tooSmall =
                    Number(formData.expected_attendees) > room.capacity;

                  return (
                    <button
                      key={room.id}
                      type="button"
                      disabled={isMaintenance}
                      onClick={() =>
                        setFormData({ ...formData, room_name: room.name })
                      }
                      className={`px-3 py-2 rounded-xl border text-left text-xs transition-all ${
                        isMaintenance
                          ? "bg-stone-100 text-stone-400 border-stone-200 cursor-not-allowed"
                          : isRoomSelected
                          ? "bg-brand-soft text-brand-ink border-brand-ink cursor-pointer"
                          : "bg-white border-stone-200 text-stone-700 hover:bg-stone-50 cursor-pointer"
                      }`}
                    >
                      <div className="font-medium truncate">{room.name}</div>
                      <div
                        className={`text-xs flex items-center gap-1 mt-0.5 ${
                          isRoomSelected
                            ? "text-brand-ink"
                            : tooSmall
                            ? "text-amber-600 font-medium"
                            : "text-stone-500"
                        }`}
                      >
                        <UsersIcon className="w-3 h-3" aria-hidden="true" />
                        <span>
                          {isMaintenance
                            ? "Maintenance"
                            : `Max ${room.capacity}`}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedRoom && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-stone-600">
                  <span className="font-medium text-stone-700">Facilities:</span>
                  {selectedRoom.has_projector && (
                    <span className="px-2 py-0.5 rounded-xl bg-white border border-stone-200">
                      Projector
                    </span>
                  )}
                  {selectedRoom.has_ac && (
                    <span className="px-2 py-0.5 rounded-xl bg-white border border-stone-200">
                      Air conditioning
                    </span>
                  )}
                  {selectedRoom.has_whiteboard && (
                    <span className="px-2 py-0.5 rounded-xl bg-white border border-stone-200">
                      Whiteboard
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Event Date & Time Window */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-2">
              <div className="md:col-span-5">
                <label className="flex items-center gap-2 text-xs font-semibold text-stone-800 mb-2">
                  <CalendarBlankIcon className="w-3.5 h-3.5 text-stone-500" aria-hidden="true" />
                  <span>Event date</span>
                  <span className="text-[#DE0808]">*</span>
                </label>
                <input
                  type="date"
                  required
                  value={formData.activity_date}
                  onChange={(e) =>
                    setFormData({ ...formData, activity_date: e.target.value })
                  }
                  className="w-full px-3 py-3 rounded-xl border border-line bg-white text-stone-900 font-semibold text-xs focus:ring-1 focus:ring-stone-900 focus:border-stone-900 outline-none cursor-pointer [color-scheme:light]"
                />
              </div>

              <div className="md:col-span-7">
                <label className="flex items-center gap-2 text-xs font-semibold text-stone-800 mb-2">
                  <ClockIcon className="w-3.5 h-3.5 text-stone-500" aria-hidden="true" />
                  <span>Time</span>
                  <span className="text-[#DE0808]">*</span>
                </label>
                <div className="p-3 rounded-xl border border-line bg-white flex flex-wrap items-center justify-between gap-2">
                  {/* From */}
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-semibold text-stone-700">
                      From
                    </span>
                    <select
                      value={formData.start_hour}
                      onChange={(e) =>
                        setFormData({ ...formData, start_hour: e.target.value })
                      }
                      className="px-2 py-1 rounded border border-line bg-white text-stone-900 font-semibold text-xs"
                    >
                      {["01","02","03","04","05","06","07","08","09","10","11","12"].map((h) => (
                        <option key={h} value={h}>{h}</option>
                      ))}
                    </select>
                    <span className="font-semibold text-stone-500">:</span>
                    <select
                      value={formData.start_minute}
                      onChange={(e) =>
                        setFormData({ ...formData, start_minute: e.target.value })
                      }
                      className="px-2 py-1 rounded border border-line bg-white text-stone-900 font-semibold text-xs"
                    >
                      {MINUTE_OPTIONS.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                    <select
                      value={formData.start_period}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          start_period: e.target.value as "AM" | "PM",
                        })
                      }
                      className="px-2 py-1 rounded border border-brand-ink bg-brand-soft text-brand-ink font-semibold text-xs"
                    >
                      <option value="AM" className="bg-white text-stone-900">AM</option>
                      <option value="PM" className="bg-white text-stone-900">PM</option>
                    </select>
                  </div>

                  <ArrowRightIcon className="w-3.5 h-3.5 text-stone-400 hidden sm:block" aria-hidden="true" />

                  {/* To */}
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-semibold text-stone-700">
                      To
                    </span>
                    <select
                      value={formData.end_hour}
                      onChange={(e) =>
                        setFormData({ ...formData, end_hour: e.target.value })
                      }
                      className="px-2 py-1 rounded border border-line bg-white text-stone-900 font-semibold text-xs"
                    >
                      {["01","02","03","04","05","06","07","08","09","10","11","12"].map((h) => (
                        <option key={h} value={h}>{h}</option>
                      ))}
                    </select>
                    <span className="font-semibold text-stone-500">:</span>
                    <select
                      value={formData.end_minute}
                      onChange={(e) =>
                        setFormData({ ...formData, end_minute: e.target.value })
                      }
                      className="px-2 py-1 rounded border border-line bg-white text-stone-900 font-semibold text-xs"
                    >
                      {MINUTE_OPTIONS.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                    <select
                      value={formData.end_period}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          end_period: e.target.value as "AM" | "PM",
                        })
                      }
                      className="px-2 py-1 rounded border border-brand-ink bg-brand-soft text-brand-ink font-semibold text-xs"
                    >
                      <option value="AM" className="bg-white text-stone-900">AM</option>
                      <option value="PM" className="bg-white text-stone-900">PM</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>

            {/* Live Conflict / Availability Banner + Alternative Suggestions */}
            {conflictResult.hasConflict ? (
              <div className="p-4 rounded-xl border border-red-300 bg-red-50 text-red-900 text-sm space-y-3">
                <div className="flex items-start gap-3">
                  <WarningCircleIcon className="w-4 h-4 shrink-0 text-red-600 mt-0.5" aria-hidden="true" />
                  <div>
                    <div className="font-semibold text-red-700">
                      This room cannot be booked like this
                    </div>
                    <div className="text-xs mt-0.5">
                      {conflictResult.message}
                    </div>
                  </div>
                </div>

                {availability && availability.alternative_rooms.length > 0 && (
                  <div className="pt-2 border-t border-red-200/80">
                    <div className="text-xs font-semibold text-red-800 flex items-center gap-1 mb-2">
                      <SparkleIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Free rooms at this time:</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {availability.alternative_rooms.map((alt) => (
                        <button
                          key={alt.id}
                          type="button"
                          onClick={() =>
                            setFormData({
                              ...formData,
                              campus: alt.campus,
                              room_name: alt.name,
                            })
                          }
                          className="px-3 py-1 rounded-xl bg-white border border-red-200 hover:border-[#DE0808] text-stone-800 font-medium text-xs transition-colors cursor-pointer"
                        >
                          Switch to {alt.campus}: {alt.name} (Max {alt.capacity})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center justify-between">
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircleIcon className="w-4 h-4 text-emerald-600" aria-hidden="true" />
                  <span>
                    {checkingAvailability
                      ? `Checking ${formData.room_name} availability...`
                      : `${formData.room_name} is free at this time.`}
                  </span>
                </div>
                <span className="text-xs font-semibold text-emerald-700">
                  {formatTimeRange(formattedStartTime, formattedEndTime)}
                </span>
              </div>
            )}

            {/* Day Busy Slots & Pending Requests Info */}
            {availability &&
              (availability.busy_slots.length > 0 ||
                availability.pending_slots.length > 0) && (
                <div className="bg-white rounded-xl p-3 border border-stone-200 text-xs space-y-2">
                  {availability.busy_slots.length > 0 && (
                    <div>
                      <div className="font-semibold text-stone-700 mb-1">
                        Booked times in {formData.room_name} on{" "}
                        {formatDate(formData.activity_date)}:
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {availability.busy_slots.map((slot) => (
                          <span
                            key={slot.id}
                            className="px-2 py-0.5 rounded-xl bg-stone-100 text-stone-700 font-semibold"
                          >
                            {formatTimeRange(slot.start_time, slot.end_time)} ({slot.title})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {availability.pending_slots.length > 0 && (
                    <div className="flex items-start gap-2 text-amber-700 bg-amber-50/80 p-2 rounded-xl border border-amber-200">
                      <InfoIcon className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        Requested and waiting for an answer on{" "}
                        {formatDate(formData.activity_date)} (
                        {availability.pending_slots
                          .map((s) => formatTimeRange(s.start_time, s.end_time))
                          .join(", ")}
                        ).
                      </span>
                    </div>
                  )}
                </div>
              )}
          </div>

          {/* SECTION 3: Budget & Supplier Info */}
          <div className="border-b border-line pb-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-stone-950 flex items-center gap-2">
                <span className="tabular-nums text-stone-500">
                  3.
                </span>
                <span>Budget and suppliers</span>
              </h3>
              <label className="flex items-center gap-2 cursor-pointer">
                <span className="text-xs font-medium text-stone-500">
                  {enableBudget ? "Enabled" : "Off"}
                </span>
                <input
                  type="checkbox"
                  checked={enableBudget}
                  onChange={(e) => setEnableBudget(e.target.checked)}
                  className="w-4 h-4 accent-stone-900 cursor-pointer"
                />
              </label>
            </div>

            {enableBudget && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">
                      Expected Budget (MMK)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. 150,000 MMK"
                      value={formData.expected_budget}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          expected_budget: e.target.value,
                        })
                      }
                      className="w-full px-4 py-3 rounded-xl border border-line bg-white text-sm focus:ring-1 focus:ring-stone-900 focus:border-stone-900 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-stone-700 mb-1">
                      Budget details
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Snacks, certificates, printed banners"
                      value={formData.budget_details}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          budget_details: e.target.value,
                        })
                      }
                      className="w-full px-4 py-3 rounded-xl border border-line bg-white text-sm focus:ring-1 focus:ring-stone-900 focus:border-stone-900 outline-none"
                    />
                  </div>
                </div>

                {/* Multiple Suppliers */}
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-medium text-stone-700">
                      External Suppliers (Catering, Printing, etc.)
                    </label>
                    <button
                      type="button"
                      onClick={handleAddSupplier}
                      className="px-3 py-1 rounded-xl bg-white text-stone-800 hover:bg-stone-100 text-xs font-semibold transition-colors flex items-center gap-1 border border-line cursor-pointer"
                    >
                      <PlusIcon className="w-3 h-3" aria-hidden="true" />
                      <span>Add supplier</span>
                    </button>
                  </div>

                  {formData.suppliers.map((supplier, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="Supplier name"
                        value={supplier.name}
                        onChange={(e) =>
                          handleSupplierChange(idx, "name", e.target.value)
                        }
                        className="flex-1 px-3 py-2 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                      />
                      <input
                        type="text"
                        placeholder="Supplier Phone Number"
                        value={supplier.phone}
                        onChange={(e) =>
                          handleSupplierChange(idx, "phone", e.target.value)
                        }
                        className="flex-1 px-3 py-2 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                      />
                      {formData.suppliers.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveSupplier(idx)}
                          className="p-2 text-stone-400 hover:text-red-600 rounded-xl hover:bg-red-50 transition-colors cursor-pointer"
                        >
                          <TrashIcon className="w-4 h-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* SECTION 4: Organiser contact */}
          <div className="border-b border-line pb-6 space-y-4">
            <h3 className="text-base font-bold text-stone-950 flex items-center gap-2">
              <span className="tabular-nums text-stone-500">
                4.
              </span>
              <span>Organiser contact</span>
              <span className="text-[#DE0808] text-xs">* Required</span>
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Full name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="Your name"
                  value={formData.organizer_name}
                  onChange={(e) =>
                    setFormData({ ...formData, organizer_name: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Club role *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Club Leader"
                  value={formData.organizer_role}
                  onChange={(e) =>
                    setFormData({ ...formData, organizer_role: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Email *
                </label>
                <input
                  type="email"
                  required
                  placeholder="coordinator@sfic.edu.mm"
                  value={formData.organizer_email}
                  onChange={(e) =>
                    setFormData({ ...formData, organizer_email: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Phone *
                </label>
                <input
                  type="tel"
                  required
                  placeholder="09 123 456 789"
                  value={formData.organizer_phone}
                  onChange={(e) =>
                    setFormData({ ...formData, organizer_phone: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                />
              </div>
            </div>
          </div>

          {/* SECTION 5: Equipment and comments */}
          <div className="border-b border-line pb-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-stone-950 flex items-center gap-2">
                <span className="tabular-nums text-stone-500">
                  5.
                </span>
                <span>Equipment and comments</span>
              </h3>
              <label className="flex items-center gap-2 cursor-pointer">
                <span className="text-xs font-medium text-stone-500">
                  {enableEquipmentNotes ? "Enabled" : "Off"}
                </span>
                <input
                  type="checkbox"
                  checked={enableEquipmentNotes}
                  onChange={(e) => setEnableEquipmentNotes(e.target.checked)}
                  className="w-4 h-4 accent-stone-900 cursor-pointer"
                />
              </label>
            </div>

            {enableEquipmentNotes && (
              <div className="space-y-4 pt-1">
                <div>
                  <label className="flex items-center gap-2 text-xs font-medium text-stone-700 mb-2">
                    <PackageIcon className="w-3.5 h-3.5 text-stone-500" aria-hidden="true" />
                    <span>Equipment needed</span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {EQUIPMENT_PRESETS.map((item) => {
                      const active = selectedEquipment.includes(item);
                      return (
                        <button
                          key={item}
                          type="button"
                          onClick={() => handleToggleEquipment(item)}
                          className={`px-3 py-2 rounded-xl text-xs font-medium border transition-all cursor-pointer ${
                            active
                              ? "bg-brand-soft text-brand-ink border-brand-ink"
                              : "bg-white text-stone-700 border-stone-200 hover:bg-stone-100"
                          }`}
                        >
                          {item}
                        </button>
                      );
                    })}
                    {customEquipmentItems.map((item) => (
                      <button
                        key={item}
                        type="button"
                        onClick={() => handleToggleEquipment(item)}
                        className="px-3 py-2 rounded-xl text-xs font-medium border bg-brand-soft text-brand-ink border-brand-ink cursor-pointer flex items-center gap-1"
                      >
                        <span>{item}</span>
                        <XIcon className="w-3 h-3" aria-hidden="true" />
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 mt-3">
                    <input
                      type="text"
                      placeholder="Add other equipment (e.g. Tripod, Flipchart)..."
                      value={customEquipmentInput}
                      onChange={(e) => setCustomEquipmentInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAddCustomEquipment();
                        }
                      }}
                      className="flex-1 px-3 py-2 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomEquipment}
                      className="px-3 py-2 rounded-xl bg-white border border-stone-200 hover:bg-stone-100 text-xs font-semibold text-stone-700 cursor-pointer flex items-center gap-1"
                    >
                      <PlusIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Add</span>
                    </button>
                  </div>
                </div>

                <textarea
                  rows={3}
                  placeholder="Mention any special room layout, setup timing, or additional notes..."
                  value={formData.additional_requests}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      additional_requests: e.target.value,
                    })
                  }
                  className="w-full p-3 rounded-xl border border-line bg-white text-sm outline-none focus:border-stone-900"
                />
              </div>
            )}
          </div>

          {/* Submit Error Alert */}
          {submitError && (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
              <WarningCircleIcon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          )}

          {/* Modal Actions */}
          <div className="pt-4 border-t border-stone-100 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-6 py-3 rounded-xl border border-stone-200 text-xs font-medium text-stone-700 hover:bg-stone-100 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || conflictResult.hasConflict}
              className="px-6 py-3 rounded-full bg-[#DE0808] hover:bg-[#C20707] text-white text-xs font-semibold transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <PaperPlaneTiltIcon className="w-4 h-4" aria-hidden="true" />
              <span>
                {submitting
                  ? isEditing
                    ? "Saving..."
                    : "Submitting..."
                  : isEditing
                  ? "Save changes"
                  : "Send request"}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

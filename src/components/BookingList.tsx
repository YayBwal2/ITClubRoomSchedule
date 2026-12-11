"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  cancelActivityProposal,
  getMyActivityProposals,
} from "@/actions/bookings";
import { loadCurrentProfile } from "@/lib/profile-cache";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";
import { ActivityProposal, ProposalStatus } from "@/types/database";
import { CurrencyDollarIcon, PackageIcon, XIcon } from "@phosphor-icons/react";
import BookingFormModal, { BookingPrefillData } from "./BookingFormModal";
import { pillTab } from "@/lib/ui";
import StatusMark from "./StatusMark";
import LoadingRows from "./LoadingRows";
import { formatDate, formatTimeRange } from "@/lib/format";

export default function BookingList() {
  const router = useRouter();
  const [proposals, setProposals] = useState<ActivityProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [todayDate, setTodayDate] = useState("");

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProposal, setEditingProposal] = useState<ActivityProposal | null>(null);
  const [prefillData, setPrefillData] = useState<BookingPrefillData | null>(null);
  const [activeFilter, setActiveFilter] = useState<"all" | ProposalStatus>("all");
  const [inspectProposal, setInspectProposal] = useState<ActivityProposal | null>(null);

  const [cancellingTarget, setCancellingTarget] = useState<ActivityProposal | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Restrict SSE from accessing bookings and load coordinator's own proposals
  useEffect(() => {
    let cancelled = false;
    const role = localStorage.getItem("cfss_current_role");
    if (role === "sse") {
      router.replace("/schedule");
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const shouldOpenModal =
      params.get("openModal") === "true" || params.get("new") === "true";

    const parsedPrefill: BookingPrefillData | null = shouldOpenModal
      ? (() => {
          const campus = params.get("campus") || undefined;
          const room_name = params.get("room") || undefined;
          const activity_date = params.get("date") || undefined;
          const rawStart = params.get("start");
          const rawEnd = params.get("end");
          const startNum = rawStart !== null ? Number(rawStart) : NaN;
          const endNum = rawEnd !== null ? Number(rawEnd) : NaN;

          const start_minutes =
            Number.isFinite(startNum) && startNum >= 0 && startNum < 1440
              ? startNum
              : undefined;
          const end_minutes =
            Number.isFinite(endNum) &&
            start_minutes !== undefined &&
            endNum > start_minutes &&
            endNum <= 1440
              ? endNum
              : undefined;

          if (
            !campus &&
            !room_name &&
            !activity_date &&
            start_minutes === undefined
          ) {
            return null;
          }

          return {
            campus,
            room_name,
            activity_date,
            start_minutes,
            end_minutes,
          };
        })()
      : null;

    Promise.all([loadCurrentProfile(), getMyActivityProposals()]).then(
      ([profileRes, proposalsRes]) => {
        if (cancelled) return;

        // Cleared only now, so a cancelled first run does not lose the request.
        if (shouldOpenModal) {
          window.history.replaceState({}, "", "/bookings");
        }

        setTodayDate(
          new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Yangon" }).format(
            new Date()
          )
        );
        if (shouldOpenModal) {
          setEditingProposal(null);
          setPrefillData(parsedPrefill);
          setIsModalOpen(true);
        }

        if (profileRes.data?.role === "sse") {
          router.replace("/schedule");
          return;
        }

        if (proposalsRes.data) {
          setProposals(proposalsRes.data);
          setLoadError(null);
        } else {
          setProposals([]);
          if (proposalsRes.error) {
            setLoadError(proposalsRes.error);
          }
        }
        setLoading(false);
      }
    );

    return () => {
      cancelled = true;
    };
  }, [router]);

  // Listen for openBookingModal custom event (e.g. from Navbar + New Booking button)
  useEffect(() => {
    const handleOpen = () => {
      setEditingProposal(null);
      setPrefillData(null);
      setIsModalOpen(true);
    };
    window.addEventListener("openBookingModal", handleOpen);
    return () => window.removeEventListener("openBookingModal", handleOpen);
  }, []);

  const filteredProposals = proposals.filter((p) => {
    if (activeFilter === "all") return true;
    return p.status === activeFilter;
  });

  const handleProposalSaved = (saved: ActivityProposal) => {
    setProposals((prev) => {
      const exists = prev.some((p) => p.id === saved.id);
      return exists
        ? prev.map((p) => (p.id === saved.id ? saved : p))
        : [saved, ...prev];
    });
    setActionMessage({
      type: "success",
      text: editingProposal
        ? `Updated "${saved.title}" successfully.`
        : `Submitted "${saved.title}" for approval.`,
    });
    setEditingProposal(null);
  };

  const canEditProposal = (item: ActivityProposal) => item.status === "pending";

  const canCancelProposal = (item: ActivityProposal) => {
    if (item.status === "pending") return true;
    if (item.status === "approved") {
      return !todayDate || item.activity_date >= todayDate;
    }
    return false;
  };

  const handleConfirmCancel = async () => {
    if (!cancellingTarget) return;
    setCancellingId(cancellingTarget.id);
    setActionMessage(null);

    const res = await cancelActivityProposal(cancellingTarget.id, cancelReason);
    setCancellingId(null);

    if (!res.success || !res.data) {
      setActionMessage({
        type: "error",
        text: res.error || "Failed to cancel the request.",
      });
      return;
    }

    const updated = res.data;
    notifyScheduleUpdated();
    setProposals((prev) =>
      prev.map((p) => (p.id === updated.id ? updated : p))
    );
    if (inspectProposal?.id === updated.id) {
      setInspectProposal(updated);
    }
    setActionMessage({
      type: "success",
      text: `Cancelled "${updated.title}". The room time slot is now released.`,
    });
    setCancellingTarget(null);
    setCancelReason("");
  };

  return (
    <div className="space-y-6">
      <header data-animate="rise" className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-stone-950">Your room requests</h1>
          <p className="mt-1 text-sm text-stone-600">
            You can change or cancel a request while it is waiting.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingProposal(null);
            setIsModalOpen(true);
          }}
          className="h-9 px-4 rounded-full bg-[#DE0808] hover:bg-[#C20707] text-white text-sm font-semibold cursor-pointer"
        >
          New request
        </button>
      </header>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        {(["all", "pending", "approved", "rejected", "cancelled"] as const).map(
          (filter) => {
            const count =
              filter === "all"
                ? proposals.length
                : proposals.filter((p) => p.status === filter).length;
            const isActive = activeFilter === filter;

            return (
              <button
                key={filter}
                type="button"
                aria-pressed={isActive}
                onClick={() => setActiveFilter(filter)}
                className={`${pillTab(isActive)} capitalize`}
              >
                {filter} ({loading ? "–" : count})
              </button>
            );
          }
        )}
      </div>

      {/* Action Feedback Banner */}
      {actionMessage && (
        <div
          className={`p-4 rounded-xl border text-xs font-medium flex items-center justify-between ${actionMessage.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
            }`}
        >
          <span>{actionMessage.text}</span>
          <button
            onClick={() => setActionMessage(null)}
            className="text-current opacity-60 hover:opacity-100 cursor-pointer"
          >
            <XIcon className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Load Error Alert */}
      {loadError && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium">
          {loadError}
        </div>
      )}

      {/* Requests, one row each */}
      {loading ? (
        <div className="rounded-xl border border-line bg-white">
          <LoadingRows label="Loading your requests..." rows={3} />
        </div>
      ) : filteredProposals.length === 0 ? (
        <div className="rounded-xl border border-line bg-white p-10 text-center text-sm text-stone-600">
          <p>
            {activeFilter === "all"
              ? "You have not requested a room yet."
              : `You have no ${activeFilter} requests.`}
          </p>
          <p className="mt-1">
            Pick a free time on the{" "}
            <a href="/schedule" className="font-semibold text-stone-950 underline underline-offset-2">
              room schedule
            </a>
            , or press New request.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {filteredProposals.map((item) => (
            <li
              key={item.id}
              data-animate="row"
              className="grid gap-x-6 gap-y-2 rounded-2xl border border-line bg-white p-4 md:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_7rem_auto] md:items-start"
            >
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-stone-950 break-words">{item.title}</h2>
                <p className="text-sm text-stone-600">
                  {item.club_name} · {item.expected_attendees} people
                </p>
              </div>

              <div className="text-sm text-stone-800">
                <p>
                  {item.room_name}, {item.campus}
                </p>
                <p className="text-stone-600">
                  {formatDate(item.activity_date)}, {formatTimeRange(item.start_time, item.end_time)}
                </p>
                {(item.status === "rejected" || item.status === "cancelled") &&
                  item.rejection_reason && (
                    <p className="mt-1 text-rose-800">
                      <span className="font-semibold">
                        {item.status === "cancelled" ? "Note: " : "Reason: "}
                      </span>
                      {item.rejection_reason}
                    </p>
                  )}
              </div>

              <div>
                <StatusMark status={item.status} />
              </div>

              <div className="flex items-center gap-4 text-sm md:justify-end">
                <button
                  type="button"
                  onClick={() => setInspectProposal(item)}
                  className="text-stone-800 underline underline-offset-2 hover:text-stone-950 cursor-pointer"
                >
                  Details
                </button>
                {canEditProposal(item) && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingProposal(item);
                      setIsModalOpen(true);
                    }}
                    className="text-stone-800 underline underline-offset-2 hover:text-stone-950 cursor-pointer"
                  >
                    Edit
                  </button>
                )}
                {canCancelProposal(item) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCancellingTarget(item);
                      setCancelReason("");
                    }}
                    className="text-[#DE0808] underline underline-offset-2 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Create / Edit Booking Form Modal */}
      <BookingFormModal
        isOpen={isModalOpen}
        editingProposal={editingProposal}
        prefillData={prefillData}
        onClose={() => {
          setIsModalOpen(false);
          setEditingProposal(null);
          setPrefillData(null);
        }}
        onSubmitSuccess={handleProposalSaved}
      />

      {/* Cancel Confirmation Modal */}
      {cancellingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div data-animate="modal" className="bg-white rounded-xl max-w-md w-full p-6 shadow-2xl border border-stone-200 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-stone-900">
                  Cancel this request?
                </h3>
                <p className="text-xs text-stone-500 mt-1">
                  Cancelling &ldquo;{cancellingTarget.title}&rdquo; will release{" "}
                  {cancellingTarget.room_name} ({formatDate(cancellingTarget.activity_date)}{" "}
                  {formatTimeRange(cancellingTarget.start_time, cancellingTarget.end_time)}).
                </p>
              </div>
              <button
                onClick={() => setCancellingTarget(null)}
                className="text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <XIcon className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Note (optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Event rescheduled to next month"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="w-full px-4 py-3 rounded-xl border border-stone-200 text-xs font-medium outline-none focus:border-stone-900"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCancellingTarget(null)}
                className="px-4 py-2 rounded-xl border border-stone-200 text-xs font-medium text-stone-700 hover:bg-stone-100 cursor-pointer"
              >
                Keep request
              </button>
              <button
                type="button"
                disabled={cancellingId === cancellingTarget.id}
                onClick={handleConfirmCancel}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {cancellingId === cancellingTarget.id
                  ? "Cancelling..."
                  : "Cancel request"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inspect Modal */}
      {inspectProposal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div data-animate="modal" className="bg-white rounded-xl max-w-xl w-full p-6 shadow-2xl border border-stone-200 relative max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setInspectProposal(null)}
              className="absolute top-5 right-5 text-stone-400 hover:text-stone-700 cursor-pointer"
            >
              <XIcon className="w-5 h-5" aria-hidden="true" />
            </button>

            <div className="mb-4">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-semibold text-[#DE0808]">
                  {inspectProposal.club_name}
                </span>
                <StatusMark status={inspectProposal.status} />
              </div>
              <h2 className="text-lg font-semibold text-stone-900">
                {inspectProposal.title}
              </h2>
              <p className="text-xs text-stone-500 mt-1">
                {inspectProposal.description}
              </p>
            </div>

            <div className="space-y-3 text-xs divide-y divide-stone-100">
              <div className="pt-2 flex items-center justify-between">
                <span className="text-stone-500 font-medium">Campus & Room</span>
                <span className="font-semibold text-stone-900">
                  {inspectProposal.campus} • {inspectProposal.room_name}
                </span>
              </div>
              <div className="pt-2 flex items-center justify-between">
                <span className="text-stone-500 font-medium">Date & Time</span>
                <span className="font-semibold text-stone-900">
                  {formatDate(inspectProposal.activity_date)} ({formatTimeRange(inspectProposal.start_time, inspectProposal.end_time)})
                </span>
              </div>
              <div className="pt-2 flex items-center justify-between">
                <span className="text-stone-500 font-medium">Attendees</span>
                <span className="font-semibold text-stone-900">
                  {inspectProposal.expected_attendees} pax
                </span>
              </div>

              {inspectProposal.organizer_name && (
                <div className="pt-2 space-y-1">
                  <span className="text-stone-500 font-medium block">
                    Organizer contact
                  </span>
                  <div className="bg-stone-50 p-3 rounded-xl space-y-1">
                    <div className="font-semibold text-stone-900">
                      {inspectProposal.organizer_name} (
                      {inspectProposal.organizer_role})
                    </div>
                    <div className="text-stone-600 flex flex-wrap items-center gap-3">
                      <span>Email: {inspectProposal.organizer_email}</span>
                      <span>Phone: {inspectProposal.organizer_phone}</span>
                    </div>
                  </div>
                </div>
              )}

              {(inspectProposal.expected_budget ||
                inspectProposal.budget_details) && (
                  <div className="pt-2 space-y-1">
                    <span className="text-stone-500 font-medium flex items-center gap-1">
                      <CurrencyDollarIcon className="w-3.5 h-3.5" aria-hidden="true" /> Budget
                    </span>
                    <div className="bg-stone-50 p-3 rounded-xl space-y-1">
                      {inspectProposal.expected_budget && (
                        <div className="font-semibold text-stone-900">
                          {inspectProposal.expected_budget}
                        </div>
                      )}
                      {inspectProposal.budget_details && (
                        <div className="text-stone-600">
                          {inspectProposal.budget_details}
                        </div>
                      )}
                    </div>
                  </div>
                )}

              {inspectProposal.suppliers &&
                inspectProposal.suppliers.length > 0 && (
                  <div className="pt-2 space-y-1">
                    <span className="text-stone-500 font-medium block">
                      Suppliers
                    </span>
                    <div className="space-y-1">
                      {inspectProposal.suppliers.map((s, idx) => (
                        <div
                          key={idx}
                          className="bg-stone-50 p-2 rounded-xl flex justify-between"
                        >
                          <span className="font-medium text-stone-800">
                            {s.name}
                          </span>
                          <span className="text-stone-600">{s.phone}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {inspectProposal.requested_equipment &&
                inspectProposal.requested_equipment.length > 0 && (
                  <div className="pt-2 space-y-2">
                    <span className="text-stone-500 font-medium flex items-center gap-1">
                      <PackageIcon className="w-3.5 h-3.5" aria-hidden="true" /> Requested Equipment
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {inspectProposal.requested_equipment.map((eq) => (
                        <span
                          key={eq}
                          className="px-3 py-1 rounded-xl bg-stone-100 text-stone-800 font-medium"
                        >
                          {eq}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

              {inspectProposal.additional_requests && (
                <div className="pt-2 space-y-1">
                  <span className="text-stone-500 font-medium block">
                    Comments & Requests
                  </span>
                  <p className="bg-stone-50 p-3 rounded-xl text-stone-700">
                    &ldquo;{inspectProposal.additional_requests}&rdquo;
                  </p>
                </div>
              )}
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              {canEditProposal(inspectProposal) && (
                <button
                  onClick={() => {
                    const target = inspectProposal;
                    setInspectProposal(null);
                    setEditingProposal(target);
                    setIsModalOpen(true);
                  }}
                  className="px-4 py-2 bg-stone-100 hover:bg-stone-200 text-stone-800 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Edit request
                </button>
              )}
              {canCancelProposal(inspectProposal) && (
                <button
                  onClick={() => {
                    setCancellingTarget(inspectProposal);
                    setCancelReason("");
                  }}
                  className="px-4 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Cancel request
                </button>
              )}
              <button
                onClick={() => setInspectProposal(null)}
                className="px-4 py-2 bg-stone-900 text-white rounded-xl text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

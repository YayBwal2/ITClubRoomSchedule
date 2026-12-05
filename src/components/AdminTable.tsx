"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { reviewActivityProposal } from "@/actions/admin";
import { getActivityProposals, resendRequestEmail } from "@/actions/bookings";
import { getPasswordResetRequests } from "@/actions/passwords";
import Link from "next/link";
import { loadCurrentProfile } from "@/lib/profile-cache";
import { canReviewRequests, homePath } from "@/lib/permissions";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";
import { pillTab } from "@/lib/ui";
import StatusMark from "@/components/StatusMark";
import LoadingRows from "@/components/LoadingRows";
import { formatDate, formatTimeRange } from "@/lib/format";
import { ActivityProposal, ProposalStatus } from "@/types/database";
import {
  LockIcon,
  MagnifyingGlassIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";

const MAX_REASON_LENGTH = 500;
const NETWORK_ERROR = "Could not reach the server. Check your connection and try again.";

export default function AdminTable() {
  const router = useRouter();
  const [proposals, setProposals] = useState<ActivityProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const [searchQuery, setSearchQuery] = useState("");
  const [inspectItem, setInspectItem] = useState<ActivityProposal | null>(null);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailNote, setEmailNote] = useState<{ ok: boolean; text: string } | null>(null);

  const resendEmail = async (item: ActivityProposal) => {
    setEmailBusy(true);
    setEmailNote(null);
    try {
      const res = await resendRequestEmail(item.id);
      setEmailNote(
        res.success
          ? { ok: true, text: "The form was emailed to the events team." }
          : { ok: false, text: res.error || "The email could not be sent." }
      );
      const status = (res.status ?? "failed") as ActivityProposal["email_status"];
      const change = {
        email_status: status,
        email_error: res.success ? null : res.error,
        ...(res.success ? { email_sent_at: new Date().toISOString() } : {}),
      };
      setInspectItem((current) => (current?.id === item.id ? { ...current, ...change } : current));
      setProposals((all) => all.map((p) => (p.id === item.id ? { ...p, ...change } : p)));
    } catch {
      setEmailNote({ ok: false, text: "Could not reach the server. Check your connection." });
    } finally {
      setEmailBusy(false);
    }
  };
  const [rejectItem, setRejectItem] = useState<ActivityProposal | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [canReview, setCanReview] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);
  // People waiting for a temporary password (Admins only).
  const [passwordRequests, setPasswordRequests] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadCurrentProfile(), getActivityProposals()])
      .then(([profileRes, proposalsRes]) => {
        if (cancelled) return;

        if (profileRes.data?.role === "admin") {
          getPasswordResetRequests()
            .then((res) => {
              if (!cancelled) setPasswordRequests(res.data?.length ?? 0);
            })
            .catch(() => undefined);
        }
        if (profileRes.data) {
          // An SSE without the club duty has nothing to do here.
          if (profileRes.data.role === "sse" && !canReviewRequests(profileRes.data)) {
            router.replace(homePath(profileRes.data));
            return;
          }
          setCanReview(canReviewRequests(profileRes.data));
        }

        if (proposalsRes.data) {
          setProposals(proposalsRes.data);
        } else {
          setLoadError(proposalsRes.error || "Failed to load proposals.");
        }
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(NETWORK_ERROR);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [router, reloadKey]);


  const handleRetry = () => {
    setLoading(true);
    setLoadError(null);
    setReloadKey((key) => key + 1);
  };

  // A dash, not 0, while the real numbers are unknown.
  const showCount = (count: number) =>
    loading || loadError ? "–" : count;

  // Refresh quietly so a refused review shows the proposal as it is now.
  const refreshProposals = () => setReloadKey((key) => key + 1);

  const handleApprove = async ({ id, updated_at }: ActivityProposal) => {
    if (!canReview) return;
    setActionError(null);

    const res = await reviewActivityProposal(id, "approved", undefined, updated_at);
    if (!res.success) {
      setActionError(res.error || "Failed to approve proposal.");
      refreshProposals();
      return;
    }

    notifyScheduleUpdated();
    setProposals((prev) =>
      prev.map((p) => (p.id === id ? { ...p, status: "approved" as ProposalStatus, rejection_reason: null } : p))
    );
  };

  const closeRejectModal = () => {
    setRejectItem(null);
    setRejectionReason("");
    setRejectError(null);
  };

  const handleRejectConfirm = async () => {
    if (!canReview || !rejectItem || isRejecting) return;

    const reason = rejectionReason.trim();
    if (!reason) {
      setRejectError("Please provide a reason for rejecting this proposal.");
      return;
    }

    setActionError(null);
    setRejectError(null);
    setIsRejecting(true);
    try {
      const res = await reviewActivityProposal(
        rejectItem.id,
        "rejected",
        reason,
        rejectItem.updated_at
      );
      if (!res.success) {
        setRejectError(res.error || "Failed to reject proposal.");
        refreshProposals();
        return;
      }

      notifyScheduleUpdated();
      setProposals((prev) =>
        prev.map((p) =>
          p.id === rejectItem.id
            ? {
                ...p,
                status: "rejected" as ProposalStatus,
                rejection_reason: reason,
              }
            : p
        )
      );
      closeRejectModal();
    } catch {
      setRejectError(NETWORK_ERROR);
    } finally {
      setIsRejecting(false);
    }
  };

  const filteredProposals = proposals.filter((p) => {
    const matchesFilter = filter === "all" ? true : p.status === filter;
    const matchesSearch =
      p.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.club_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.room_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.campus.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesFilter && matchesSearch;
  });

  return (
    <div className="space-y-6">
      {/* Coordinator Warning Banner if Coordinator opens Admin URL */}
      {!loading && !canReview && (
        <div className="p-4 rounded-xl bg-amber-50 border-2 border-amber-300 text-amber-900 text-xs flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <LockIcon className="w-5 h-5 text-amber-600 shrink-0" aria-hidden="true" />
            <div>
              <span className="font-semibold text-amber-800">Reviewers only: </span>
              <span>
                Only an Admin or the club SSE can approve or reject.
              </span>
            </div>
          </div>
          <a
            href="/login"
            className="px-4 py-2 rounded-full bg-[#DE0808] hover:bg-[#C20707] text-white font-semibold text-xs shrink-0 cursor-pointer transition-colors"
          >
            Log in
          </a>
        </div>
      )}

      {passwordRequests > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>
            {passwordRequests === 1
              ? "1 person asked for a new password."
              : `${passwordRequests} people asked for a new password.`}
          </span>
          <Link href="/users" className="font-semibold underline underline-offset-2">
            Open Users
          </Link>
        </div>
      )}

      <header data-animate="rise">
        <h1 className="text-2xl font-bold text-stone-950">Club room requests</h1>
        <p className="mt-1 text-sm text-stone-600">
          Approve a request, or reject it with a reason.
        </p>
      </header>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {/* Status Filter Buttons */}
        <div className="flex flex-wrap gap-2">
          {(["pending", "approved", "rejected", "all"] as const).map((s) => {
            const count =
              s === "all" ? proposals.length : proposals.filter((p) => p.status === s).length;
            const isActive = filter === s;

            return (
              <button
                key={s}
                type="button"
                aria-pressed={isActive}
                onClick={() => setFilter(s)}
                className={`${pillTab(isActive)} capitalize`}
              >
                {s} ({showCount(count)})
              </button>
            );
          })}
        </div>

        {/* Search Input */}
        <div className="relative">
          <MagnifyingGlassIcon className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="text"
            placeholder="Search requests"
            aria-label="Search requests"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="block w-full pl-10 pr-3 py-2 rounded-xl border border-line bg-white text-sm focus:border-stone-900 outline-none"
          />
        </div>
      </div>

      {/* Action Error Alert (e.g., room overlap conflict or unauthorized) */}
      {actionError && (
        <div data-animate="notice" className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2">
          <WarningCircleIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Main Table */}
      <div className="bg-white rounded-xl border border-stone-200/90 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="stack-table w-full text-left text-sm">
            <thead className="border-b border-line text-stone-700 font-semibold">
              <tr>
                <th className="py-4 px-4">Event and club</th>
                <th className="py-4 px-4">Room</th>
                <th className="py-4 px-4">Date and time</th>
                <th className="py-4 px-4">Attendees</th>
                <th className="py-4 px-4">Status</th>
                <th className="py-4 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {loading ? (
                <tr>
                  <td colSpan={6}>
                    <LoadingRows label="Loading requests..." />
                  </td>
                </tr>
              ) : loadError ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center">
                    <div role="alert" className="text-rose-700">
                      <p className="font-semibold">Requests could not be loaded.</p>
                      <p className="mt-1 font-medium">{loadError}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleRetry}
                      className="mt-3 px-4 py-2 rounded-full text-xs font-semibold text-white bg-[#DE0808] hover:bg-[#C20707] cursor-pointer"
                    >
                      Try again
                    </button>
                  </td>
                </tr>
              ) : filteredProposals.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-stone-400">
                    <p className="font-medium">No requests here.</p>
                  </td>
                </tr>
              ) : (
                filteredProposals.map((item) => (
                  <tr key={item.id} data-animate="row" className="hover:bg-stone-50/70 transition-colors">
                    {/* Event & Club */}
                    <td className="py-4 px-4">
                      <div className="font-semibold text-stone-900 text-sm">{item.title}</div>
                      <div className="text-stone-600">{item.club_name}</div>
                      {(item.email_status === "failed" || item.email_status === "not_set_up") && (
                        <div className="text-xs text-rose-700">Form not emailed</div>
                      )}
                    </td>

                    {/* Room & Campus */}
                    <td data-label="Room" className="py-3 px-4 text-stone-800">
                      <div>{item.room_name}</div>
                      <div className="text-stone-500">{item.campus}</div>
                    </td>

                    {/* Date & Time */}
                    <td data-label="Date and time" className="py-3 px-4 text-stone-800">
                      <div>{formatDate(item.activity_date)}</div>
                      <div className="text-stone-500">
                        {formatTimeRange(item.start_time, item.end_time)}
                      </div>
                    </td>

                    {/* Attendees */}
                    <td data-label="Attendees" className="py-3 px-4 text-stone-800">
                      {item.expected_attendees}
                    </td>

                    {/* Status Badge */}
                    <td data-label="Status" className="py-3 px-4">
                      <StatusMark status={item.status} />
                    </td>

                    {/* Actions: Approve & Reject are ONLY available to Admin, NEVER Coordinator */}
                    <td className="py-4 px-4 text-right">
                      <div className="flex flex-wrap items-center justify-start lg:justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => { setInspectItem(item); setEmailNote(null); }}
                          className="px-2 py-2 text-stone-700 underline underline-offset-2 hover:text-stone-950 cursor-pointer"
                        >
                          Details
                        </button>

                        {canReview && item.status === "pending" && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleApprove(item)}
                              className="px-3 py-2 rounded-full bg-mint-ink hover:bg-[#05402c] text-white font-semibold cursor-pointer"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectItem(item)}
                              className="px-3 py-2 rounded-full border border-stone-300 bg-white hover:bg-brand-soft text-brand-ink cursor-pointer"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inspect Proposal Modal */}
      {inspectItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div data-animate="modal" className="bg-white rounded-xl max-w-xl w-full p-6 shadow-2xl border border-stone-200 relative max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setInspectItem(null)}
              className="absolute top-5 right-5 text-stone-400 hover:text-stone-700"
            >
              <XIcon className="w-5 h-5" aria-hidden="true" />
            </button>

            <div className="mb-4">
              <span className="text-xs font-semibold text-[#DE0808]">{inspectItem.club_name}</span>
              <h2 className="text-lg font-semibold text-stone-900 mt-1">{inspectItem.title}</h2>
              <p className="text-xs text-stone-500 mt-1">{inspectItem.description}</p>
            </div>

            {/* Whether the Event Request Form reached the events team */}
            <div className="mb-4 rounded-xl border border-line bg-stone-50 p-3 text-sm">
              <p className="text-stone-800">
                <span className="font-semibold">Event Request Form: </span>
                {inspectItem.email_status === "sent"
                  ? `emailed to the events team${inspectItem.email_sent_at ? ` on ${formatDate(inspectItem.email_sent_at.slice(0, 10))}` : ""}.`
                  : inspectItem.email_status === "not_set_up"
                    ? "not emailed, because email is not set up yet."
                    : inspectItem.email_status === "failed"
                      ? `not emailed. ${inspectItem.email_error ?? ""}`
                      : "not emailed (sent before email was added)."}
              </p>
              {canReview && (
                <button
                  type="button"
                  disabled={emailBusy}
                  onClick={() => resendEmail(inspectItem)}
                  className="mt-2 rounded-full border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-100 cursor-pointer disabled:opacity-50"
                >
                  {emailBusy
                    ? "Sending..."
                    : inspectItem.email_status === "sent"
                      ? "Send the form again"
                      : "Send the form now"}
                </button>
              )}
              {emailNote && (
                <p role="status" className={`mt-2 text-xs ${emailNote.ok ? "text-emerald-800" : "text-rose-800"}`}>
                  {emailNote.text}
                </p>
              )}
            </div>

            <div className="space-y-3 text-xs divide-y divide-stone-100">
              <div className="pt-2 flex items-center justify-between">
                <span className="text-stone-500 font-medium">Campus & Room</span>
                <span className="font-semibold text-stone-900">{inspectItem.campus} • {inspectItem.room_name}</span>
              </div>
              <div className="pt-2 flex items-center justify-between">
                <span className="text-stone-500 font-medium">Activity Date & Time</span>
                <span className="font-semibold text-stone-900">{formatDate(inspectItem.activity_date)} ({formatTimeRange(inspectItem.start_time, inspectItem.end_time)})</span>
              </div>
              <div className="pt-2 flex items-center justify-between">
                <span className="text-stone-500 font-medium">Expected attendees</span>
                <span className="font-semibold text-stone-900">{inspectItem.expected_attendees} attendees</span>
              </div>

              {inspectItem.organizer_name && (
                <div className="pt-2 space-y-1">
                  <span className="text-stone-500 font-medium block">Organizer</span>
                  <div className="bg-stone-50 p-3 rounded-xl space-y-1">
                    <div className="font-semibold text-stone-900">{inspectItem.organizer_name} ({inspectItem.organizer_role})</div>
                    <div className="text-stone-600 flex items-center gap-3">
                      <span>Email: {inspectItem.organizer_email}</span>
                      <span>Phone: {inspectItem.organizer_phone}</span>
                    </div>
                  </div>
                </div>
              )}

              {inspectItem.suppliers && inspectItem.suppliers.length > 0 && (
                <div className="pt-2 space-y-1">
                  <span className="text-stone-500 font-medium block">External suppliers</span>
                  <div className="space-y-1">
                    {inspectItem.suppliers.map((s, idx) => (
                      <div key={idx} className="bg-stone-50 p-2 rounded-xl flex justify-between">
                        <span className="font-medium text-stone-800">{s.name}</span>
                        <span className="text-stone-600">{s.phone}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(inspectItem.expected_budget || inspectItem.budget_details) && (
                <div className="pt-2 space-y-1">
                  <span className="text-stone-500 font-medium block">Budget</span>
                  <div className="bg-stone-50 p-3 rounded-xl space-y-1 text-stone-700">
                    <div className="font-semibold text-stone-900">{inspectItem.expected_budget || "Amount not given"}</div>
                    {inspectItem.budget_details && <p className="whitespace-pre-wrap">{inspectItem.budget_details}</p>}
                  </div>
                </div>
              )}

              {inspectItem.requested_equipment && inspectItem.requested_equipment.length > 0 && (
                <div className="pt-2 space-y-1">
                  <span className="text-stone-500 font-medium block">Equipment</span>
                  <p className="bg-stone-50 p-3 rounded-xl font-medium text-stone-800">
                    {inspectItem.requested_equipment.join(", ")}
                  </p>
                </div>
              )}

              {inspectItem.additional_requests && (
                <div className="pt-2 space-y-1">
                  <span className="text-stone-500 font-medium block">Special requests</span>
                  <p className="bg-stone-50 p-3 rounded-xl text-stone-700">
                    &ldquo;{inspectItem.additional_requests}&rdquo;
                  </p>
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setInspectItem(null)}
                className="px-4 py-2 bg-stone-100 hover:bg-stone-200 text-stone-700 rounded-xl text-xs font-medium cursor-pointer"
              >
                Close
              </button>
              {canReview && inspectItem.status === "pending" && (
                <>
                  <button
                    onClick={() => {
                      handleApprove(inspectItem);
                      setInspectItem(null);
                    }}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold cursor-pointer"
                  >
                    Approve request
                  </button>
                  <button
                    onClick={() => {
                      setRejectItem(inspectItem);
                      setInspectItem(null);
                    }}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-semibold cursor-pointer"
                  >
                    Reject...
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reject Reason Modal (reviewers only) */}
      {canReview && rejectItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div data-animate="modal" className="bg-white rounded-xl max-w-md w-full p-6 shadow-2xl border border-stone-200">
            <h3 className="text-base font-semibold text-stone-900 mb-1">Reject request</h3>
            <p className="text-xs text-stone-500 mb-4">
              Please state the reason for rejecting &ldquo;{rejectItem.title}&rdquo;. The coordinator will see this message.
            </p>

            <textarea
              rows={3}
              required
              maxLength={MAX_REASON_LENGTH}
              aria-label="Rejection reason (required)"
              placeholder="e.g. Facility is already reserved for semester exams."
              value={rejectionReason}
              onChange={(e) => {
                setRejectionReason(e.target.value);
                setRejectError(null);
              }}
              className="w-full p-3 rounded-xl border border-stone-200 text-xs font-medium focus:border-stone-900 outline-none"
            />
            <p className="mt-1 text-xs text-stone-400">
              Required • {rejectionReason.length}/{MAX_REASON_LENGTH}
            </p>

            {rejectError && (
              <div role="alert" className="mt-3 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2">
                <WarningCircleIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{rejectError}</span>
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={closeRejectModal}
                disabled={isRejecting}
                className="px-4 py-2 rounded-xl text-xs font-medium text-stone-600 hover:bg-stone-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                onClick={handleRejectConfirm}
                disabled={!rejectionReason.trim() || isRejecting}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isRejecting ? "Rejecting..." : "Reject request"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

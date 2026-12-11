"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CheckCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { loadCurrentProfile } from "@/lib/profile-cache";
import { canEditTimetable, canReviewRequests } from "@/lib/permissions";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";
import LoadingRows from "@/components/LoadingRows";
import { pillTab } from "@/lib/ui";

const NETWORK_ERROR =
  "Could not reach the server. Check your connection and try again.";

export const inputClass =
  "w-full px-3 py-2 rounded-xl border border-stone-300 bg-white text-sm text-stone-900 outline-none focus:border-stone-900 disabled:opacity-60";
export const primaryButton =
  "px-3 py-2 rounded-full text-sm font-semibold text-white bg-[#DE0808] hover:bg-[#C20707] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
export const secondaryButton =
  "px-3 py-2 rounded-full text-sm text-stone-800 bg-white border border-stone-300 hover:bg-stone-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
/** Compact buttons for actions on each row of a list. */
export const smallButton =
  "whitespace-nowrap rounded-full border border-stone-300 bg-white px-3 py-1 text-xs font-medium text-stone-800 hover:bg-stone-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
export const cardClass = "bg-white rounded-2xl border border-line";
export const headCell = "py-3 px-4 text-left font-semibold";
export const cell = "py-3 px-4 align-top";

type Loader<T> = () => Promise<{ data: T | null; error: string | null }>;

/** Load data from a Server Action. `loader` must keep the same identity. */
export function useServerData<T>(loader: Loader<T>) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    loader: Loader<T>;
    data: T | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    loader()
      .then(({ data, error }) => {
        if (cancelled) return;
        setResult({
          loader,
          data,
          error: data ? null : error || "Failed to load.",
        });
      })
      .catch(() => {
        if (!cancelled) setResult({ loader, data: null, error: NETWORK_ERROR });
      });
    return () => {
      cancelled = true;
    };
  }, [loader, version]);

  const current = result?.loader === loader ? result : null;
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    loading: !current,
    reload,
  };
}

export interface Notice {
  type: "success" | "error";
  text: string;
}

/** Run a change, report the outcome, and refresh on success. */
export function useAction(onSuccess: () => void) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const run = async <R extends { success: boolean; error: string | null }>(
    action: () => Promise<R>,
    successText: (result: R) => string
  ): Promise<boolean> => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await action();
      if (!result.success) {
        setNotice({
          type: "error",
          text: result.error || "The change could not be saved.",
        });
        return false;
      }
      setNotice({ type: "success", text: successText(result) });
      notifyScheduleUpdated();
      onSuccess();
      return true;
    } catch {
      setNotice({ type: "error", text: NETWORK_ERROR });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { busy, notice, run };
}

/** The signed-in user. Buttons are hidden from others; the server enforces it. */
export function useCurrentUser() {
  const { data } = useServerData(loadCurrentProfile);
  return {
    user: data,
    isAdmin: data?.role === "admin",
    canEditTimetable: canEditTimetable(data),
  };
}

const TABS = [
  { label: "Overview", href: "/overview" },
  { label: "Rooms", href: "/rooms" },
  { label: "Timetable", href: "/timetable" },
  { label: "Users", href: "/users" },
  { label: "Server", href: "/server", adminOnly: true },
];

export function ManageShell({
  title,
  description,
  notice,
  children,
}: {
  title: string;
  description: string;
  notice?: Notice | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { user } = useCurrentUser();

  return (
    <div className="space-y-6">
      <header data-animate="rise" className="space-y-3">
        <div>
          <h1 className="text-2xl font-bold text-stone-950">{title}</h1>
          <p className="mt-1 text-sm text-stone-600">{description}</p>
          {user?.role === "sse" && (
            <p className="mt-1 text-sm text-stone-600">
              Student Services Executive:{" "}
              {canEditTimetable(user) && canReviewRequests(user)
                ? "you can change classes and answer club requests."
                : canEditTimetable(user)
                  ? "you can change the class timetable."
                  : canReviewRequests(user)
                    ? "you can answer club requests. These screens are view only."
                    : "view only."}
            </p>
          )}
        </div>
        <nav aria-label="Management sections" className="flex flex-wrap gap-2">
          {TABS.filter((tab) => !("adminOnly" in tab) || user?.role === "admin").map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={pathname === tab.href ? "page" : undefined}
              className={pillTab(pathname === tab.href)}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
      </header>

      {notice && (
        <div
          key={notice.text}
          data-animate="notice"
          role={notice.type === "error" ? "alert" : "status"}
          className={`p-4 rounded-xl border text-xs font-medium flex items-center gap-2 ${
            notice.type === "error"
              ? "bg-rose-50 border-rose-200 text-rose-800"
              : "bg-emerald-50 border-emerald-200 text-emerald-800"
          }`}
        >
          {notice.type === "error" ? (
            <WarningCircleIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircleIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {children}
    </div>
  );
}

/** Loading, error and empty messages shared by the management lists. */
export function DataState({
  loading,
  error,
  empty,
  emptyText,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  empty: boolean;
  emptyText: string;
  onRetry: () => void;
}) {
  if (!loading && !error && !empty) return null;
  return (
    <div className="py-10 px-4 text-center text-xs font-medium text-stone-500">
      {loading ? (
        <LoadingRows />
      ) : error ? (
        <div role="alert" className="text-rose-700 space-y-3">
          <p>{error}</p>
          <button type="button" onClick={onRetry} className={primaryButton}>
            Try again
          </button>
        </div>
      ) : (
        <p>{emptyText}</p>
      )}
    </div>
  );
}

export function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-stone-600 mb-1">
        {label}
      </span>
      {children}
    </label>
  );
}

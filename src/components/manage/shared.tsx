"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { getCurrentProfile } from "@/actions/profiles";
import { notifyScheduleUpdated } from "@/lib/schedule-sync";

const NETWORK_ERROR =
  "Could not reach the server. Check your connection and try again.";

export const inputClass =
  "w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-900 outline-none focus:border-[#DE0808] disabled:opacity-60";
export const primaryButton =
  "px-4 py-2 rounded-xl text-xs font-black text-white bg-[#DE0808] hover:bg-[#C20707] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
export const secondaryButton =
  "px-3 py-1.5 rounded-lg text-xs font-bold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
export const cardClass =
  "bg-white rounded-3xl border border-slate-200/90 shadow-sm";
export const headCell = "py-3 px-4 text-left font-black";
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

/** The signed-in user. Buttons are hidden for non-admins; the server enforces it. */
export function useCurrentUser() {
  const { data } = useServerData(getCurrentProfile);
  return { user: data, isAdmin: data?.role === "admin" };
}

const TABS = [
  { label: "Overview", href: "/overview" },
  { label: "Rooms", href: "/rooms" },
  { label: "Timetable", href: "/timetable" },
  { label: "Users", href: "/users" },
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
    <div className="space-y-5">
      <nav aria-label="Management sections" className="flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={pathname === tab.href ? "page" : undefined}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-black ${
              pathname === tab.href
                ? "bg-[#DE0808] text-white"
                : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
            }`}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      <div className={`${cardClass} p-6`}>
        <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
          {title}
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-1">{description}</p>
        {user?.role === "sse" && (
          <p className="mt-2 text-xs font-bold text-blue-700">
            Student Services Executive: view only.
          </p>
        )}
      </div>

      {notice && (
        <div
          role={notice.type === "error" ? "alert" : "status"}
          className={`p-4 rounded-2xl border text-xs font-bold flex items-center gap-2 ${
            notice.type === "error"
              ? "bg-rose-50 border-rose-200 text-rose-800"
              : "bg-emerald-50 border-emerald-200 text-emerald-800"
          }`}
        >
          {notice.type === "error" ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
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
    <div className="py-10 px-4 text-center text-xs font-bold text-slate-500">
      {loading ? (
        <p role="status">Loading...</p>
      ) : error ? (
        <div role="alert" className="text-rose-700 space-y-3">
          <p>{error}</p>
          <button type="button" onClick={onRetry} className={primaryButton}>
            Try Again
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
      <span className="block text-[11px] font-black text-slate-500 uppercase mb-1">
        {label}
      </span>
      {children}
    </label>
  );
}

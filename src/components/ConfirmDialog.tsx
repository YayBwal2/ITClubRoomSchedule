"use client";

import { useEffect, useRef, useState } from "react";
import { primaryButton, secondaryButton } from "@/components/manage/shared";

interface Question {
  title: string;
  text?: string;
  /** The button that goes ahead, named after what it does: "Delete room" */
  action: string;
  /** The button that changes nothing. Defaults to "Cancel". */
  keep?: string;
  /** Cannot be undone, or takes something away: keyboard focus starts on the safe button. */
  danger?: boolean;
}

type Asked = Question & { id: number; answer: (yes: boolean) => void };

let show: ((asked: Asked) => void) | null = null;
let asked = 0;

/** Ask before doing something, in the app's own dialog. Resolves true to go ahead. */
export function confirmAction(question: Question): Promise<boolean> {
  return new Promise((answer) => {
    if (show) show({ ...question, id: ++asked, answer });
    else answer(false);
  });
}

/** Placed once in the root layout; `confirmAction` opens it from anywhere. */
export default function ConfirmDialog() {
  const [current, setCurrent] = useState<Asked | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const safeButton = useRef<HTMLButtonElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    show = (next) =>
      setCurrent((open) => {
        open?.answer(false);
        return next;
      });
    return () => {
      show = null;
    };
  }, []);

  useEffect(() => {
    if (!current) return;
    // The browser keeps focus inside, closes on Escape and returns focus after.
    if (!dialog.current?.open) dialog.current?.showModal();
    (current.danger ? safeButton : actionButton).current?.focus();
  }, [current]);

  if (!current) return null;

  const close = (yes: boolean) => {
    dialog.current?.close();
    current.answer(yes);
    setCurrent(null);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="confirm-title"
      aria-describedby={current.text ? "confirm-text" : undefined}
      onCancel={(e) => {
        e.preventDefault();
        close(false);
      }}
      onClick={(e) => {
        // A click on the dark area around the box.
        if (e.target === e.currentTarget) close(false);
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md bg-transparent p-0 backdrop:bg-black/60"
    >
      <div
        key={current.id}
        data-animate="modal"
        className="rounded-2xl border border-line bg-white p-6 text-left text-stone-900"
      >
        <h2 id="confirm-title" className="text-lg font-bold text-stone-950 break-words">
          {current.title}
        </h2>
        {current.text && (
          <p id="confirm-text" className="mt-2 text-sm text-stone-600 break-words">
            {current.text}
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button ref={safeButton} type="button" onClick={() => close(false)} className={`${secondaryButton} !px-4`}>
            {current.keep ?? "Cancel"}
          </button>
          <button ref={actionButton} type="button" onClick={() => close(true)} className={`${primaryButton} !px-4`}>
            {current.action}
          </button>
        </div>
      </div>
    </dialog>
  );
}

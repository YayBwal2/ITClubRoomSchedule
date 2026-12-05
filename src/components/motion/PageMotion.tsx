"use client";

import { useEffect } from "react";
import gsap from "gsap";

/**
 * GSAP animations for the whole app. Mark an element `data-animate="..."` and
 * it animates once, when it first appears:
 *
 *   rise    page headers and panels settle into place
 *   row     list items arrive one after another
 *   grow    timetable blocks grow out from their start time
 *   modal   dialogs, notice: messages, menu: the phone menu
 *
 * Items that appear together are staggered, but a whole group always starts
 * within a few tenths of a second, so nothing waits on an animation. Data that
 * refreshes in place keeps its elements and does not animate again. Nothing
 * moves when the device asks for reduced motion.
 */
// power4.out is the same curve as cubic-bezier(0.22, 1, 0.36, 1), used by the CSS.
const PRESETS = {
  rise: { from: { y: 14, opacity: 0 }, duration: 0.55, ease: "power4.out", stagger: 0.2 },
  row: { from: { y: 10, opacity: 0 }, duration: 0.45, ease: "power3.out", stagger: 0.35 },
  grow: {
    from: { scaleX: 0.82, opacity: 0, transformOrigin: "0% 50%" },
    duration: 0.55,
    ease: "power4.out",
    stagger: 0.3,
  },
  modal: { from: { y: 24, scale: 0.98, opacity: 0 }, duration: 0.45, ease: "power4.out", stagger: 0 },
  notice: { from: { y: -8, opacity: 0 }, duration: 0.3, ease: "power4.out", stagger: 0 },
  menu: { from: { y: -8, opacity: 0 }, duration: 0.4, ease: "power4.out", stagger: 0.15 },
} as const;

type Kind = keyof typeof PRESETS;
const SELECTOR = "[data-animate]";

function findTargets(root: Element): HTMLElement[] {
  const inside = Array.from(root.querySelectorAll<HTMLElement>(SELECTOR));
  return root.matches(SELECTOR) ? [root as HTMLElement, ...inside] : inside;
}

export default function PageMotion() {
  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const seen = new WeakSet<Element>();
    const running = new Set<gsap.core.Tween>();

    // `alreadyVisible`: content the server already drew moves, but never blinks out.
    const reveal = (targets: HTMLElement[], alreadyVisible: boolean) => {
      const fresh = targets.filter((element) => !seen.has(element));
      fresh.forEach((element) => seen.add(element));
      if (reducedMotion.matches || document.hidden) return;

      for (const kind of Object.keys(PRESETS) as Kind[]) {
        const group = fresh.filter((element) => element.dataset.animate === kind);
        if (group.length === 0) continue;
        const { from, duration, ease, stagger } = PRESETS[kind];
        const tween = gsap.fromTo(
          group,
          alreadyVisible ? { ...from, opacity: 1 } : { ...from },
          {
            x: 0,
            y: 0,
            scale: 1,
            scaleX: 1,
            opacity: 1,
            duration,
            ease,
            stagger: { amount: Math.min(stagger, Math.max(0, group.length - 1) * 0.05) },
            // Leave no inline styles behind, so hovers and layouts work as written.
            clearProps: "opacity,transform,translate,rotate,scale,transformOrigin",
            onComplete: () => {
              running.delete(tween);
            },
          }
        );
        running.add(tween);
      }
    };

    reveal(findTargets(document.body), true);

    const observer = new MutationObserver((records) => {
      const added = records
        .flatMap((record) => Array.from(record.addedNodes))
        .filter((node): node is Element => node instanceof Element)
        .flatMap(findTargets);
      if (added.length > 0) reveal(added, false);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      // Finish rather than freeze, so nothing is left half transparent.
      running.forEach((tween) => tween.progress(1).kill());
    };
  }, []);

  return null;
}

"use client";

import { useEffect } from "react";
import gsap from "gsap";

/**
 * Short animations for things that open on top of a screen: dialogs, messages
 * and the phone menu. Mark them `data-animate="..."`. Page content does not
 * animate. Nothing moves when the visitor asks for reduced motion.
 */
const PRESETS = {
  // power4.out is the same curve as cubic-bezier(0.22, 1, 0.36, 1)
  modal: { from: { y: 24, opacity: 0 }, duration: 0.5, ease: "power4.out" },
  notice: { from: { y: -8, opacity: 0 }, duration: 0.3, ease: "power4.out" },
  menu: { from: { y: -8, opacity: 0 }, duration: 0.5, ease: "power4.out" },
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

    const reveal = (targets: HTMLElement[]) => {
      const fresh = targets.filter((element) => !seen.has(element));
      fresh.forEach((element) => seen.add(element));
      if (reducedMotion.matches || document.hidden) return;

      for (const kind of Object.keys(PRESETS) as Kind[]) {
        const group = fresh.filter((element) => element.dataset.animate === kind);
        if (group.length === 0) continue;
        const { from, duration, ease } = PRESETS[kind];
        const tween = gsap.fromTo(
          group,
          { ...from },
          {
            y: 0,
            opacity: 1,
            duration,
            ease,
            // Leave no inline styles behind (sticky cells and hovers need that).
            clearProps: "opacity,transform,translate,rotate,scale",
            onComplete: () => {
              running.delete(tween);
            },
          }
        );
        running.add(tween);
      }
    };

    const observer = new MutationObserver((records) => {
      const added = records
        .flatMap((record) => Array.from(record.addedNodes))
        .filter((node): node is Element => node instanceof Element)
        .flatMap(findTargets);
      if (added.length > 0) reveal(added);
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

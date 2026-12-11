/** Class names shared by the screens, so tabs and labels look the same everywhere. */

/** A rounded tab: campus, status filter or management section. */
export const pillTab = (active: boolean) =>
  `whitespace-nowrap rounded-full px-4 py-2 text-sm cursor-pointer ${
    active
      ? "bg-brand-soft font-semibold text-brand-ink"
      : "bg-white text-stone-700 hover:bg-stone-100"
  }`;

/** A soft colour with text dark enough to read on it. */
export const TONES = {
  mint: "bg-mint text-mint-ink",
  lilac: "bg-lilac text-lilac-ink",
  peach: "bg-peach text-peach-ink",
  butter: "bg-butter text-butter-ink",
  sky: "bg-sky-soft text-sky-ink",
  plum: "bg-plum text-plum-ink",
  rose: "bg-brand-soft text-brand-ink",
  stone: "bg-stone-200 text-stone-700",
} as const;

export type Tone = keyof typeof TONES;

export const badge = (tone: Tone) =>
  `inline-block rounded-full px-3 py-1 text-xs font-semibold ${TONES[tone]}`;

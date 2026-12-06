/** Grey bars in the shape of the list that is on its way. */
export default function LoadingRows({
  label = "Loading...",
  rows = 4,
}: {
  label?: string;
  rows?: number;
}) {
  return (
    <div role="status" className="divide-y divide-stone-200">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          aria-hidden="true"
          className="grid grid-cols-[2fr_1fr_1fr] gap-6 px-4 py-4 motion-safe:animate-pulse"
        >
          <span className="h-4 rounded bg-stone-200" />
          <span className="h-4 rounded bg-stone-200" />
          <span className="h-4 rounded bg-stone-100" />
        </div>
      ))}
    </div>
  );
}

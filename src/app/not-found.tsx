import Link from "next/link";

export const metadata = { title: "Page not found - Strategy First College" };

export default function NotFound() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-2xl font-semibold text-stone-950">Page not found</h1>
      <p className="mt-2 text-sm text-stone-600">
        This address does not match any page. It may have been typed wrongly.
      </p>
      <Link
        href="/schedule"
        className="mt-6 inline-block rounded-full bg-[#DE0808] px-3 py-2 text-sm font-semibold text-white hover:bg-[#C20707]"
      >
        Go to the room schedule
      </Link>
    </div>
  );
}

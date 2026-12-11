"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { ListIcon, UserIcon, XIcon } from "@phosphor-icons/react";
import { pillTab } from "@/lib/ui";
import { loadCurrentProfile } from "@/lib/profile-cache";
import { canEditTimetable, canReviewRequests, homePath } from "@/lib/permissions";
import { signOutAndClearSession } from "@/lib/firebase/auth-client";
import { UserRole, SseDuty } from "@/types/database";

export interface NavItem {
  label: string;
  href: string;
}

export default function Navbar() {
  const router = useRouter();
  const pathname = usePathname();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [currentRole, setCurrentRole] = useState<UserRole>("coordinator");
  const [avatarPreview, setAvatarPreview] = useState<string>("");
  const [duties, setDuties] = useState<SseDuty[]>([]);

  const handleLogout = async () => {
    await signOutAndClearSession();
    router.push("/login");
  };

  // Sync role from authenticated Firestore profile and avatar from localStorage
  useEffect(() => {
    if (pathname === "/login" || pathname === "/new-password") return;

    let cancelled = false;
    const saved = localStorage.getItem("cfss_current_role") as UserRole;
    const savedAvatar = localStorage.getItem("cfss_user_avatar");

    loadCurrentProfile().then((res) => {
      if (cancelled) return;
      if (savedAvatar) {
        setAvatarPreview(savedAvatar);
      }
      if (res.data?.must_change_password) {
        // A temporary password from an Admin: choose a new one before anything else.
        router.replace("/new-password");
        return;
      }
      if (res.data) {
        setCurrentRole(res.data.role);
        setDuties(res.data.sse_duties ?? []);
        localStorage.setItem("cfss_current_role", res.data.role);
        localStorage.setItem("cfss_user_name", res.data.full_name);
      } else if (saved === "coordinator" || saved === "admin" || saved === "sse") {
        setCurrentRole(saved);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [pathname, router]);

  // Hide navbar on the sign-in screens
  if (pathname === "/login" || pathname === "/new-password") {
    return null;
  }

  const me = { role: currentRole, sse_duties: duties };
  // Home link based on role and duties
  const homeHref = currentRole === "admin" ? "/admin" : homePath(me);

  // Navigation Links based on logged-in portal role:
  // - Coordinator: Bookings, Room Schedule
  // - Admin: Admin Portal, Management, Bookings, Room Schedule
  // - SSE: Overview, Room Schedule
  const navItems: NavItem[] =
    currentRole === "admin"
      ? [
          { label: "Requests", href: "/admin" },
          { label: "Manage", href: "/overview" },
          { label: "Bookings", href: "/bookings" },
          { label: "Room schedule", href: "/schedule" },
        ]
      : currentRole === "sse"
      ? [
          ...(canReviewRequests(me)
            ? [{ label: "Requests", href: "/admin" }]
            : []),
          ...(canEditTimetable(me)
            ? [{ label: "Timetable", href: "/timetable" }]
            : []),
          { label: "Overview", href: "/overview" },
          { label: "Room schedule", href: "/schedule" },
        ]
      : [
          { label: "Bookings", href: "/bookings" },
          { label: "Room schedule", href: "/schedule" },
        ];

  const roleDisplay =
    currentRole === "admin"
      ? "Admin"
      : currentRole === "sse"
      ? "SSE"
      : "Coordinator";

  // The management link stays highlighted on all of its sections.
  const isCurrentActive = (href: string) =>
    pathname === href ||
    (href === "/overview" &&
      ["/rooms", "/timetable", "/users", "/server"].includes(pathname));

  const avatar = avatarPreview ? (
    <img src={avatarPreview} alt="" className="w-full h-full object-cover" />
  ) : (
    <UserIcon className="w-4 h-4 text-stone-500" aria-hidden="true" />
  );

  return (
    <header className="sticky top-0 z-40 w-full bg-white border-b border-line">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex h-16 items-center justify-between gap-6">
        <Link href={homeHref} className="flex items-center shrink-0">
          <Image
            src="/sfic-horizontal-logo.png"
            alt="Strategy First International College"
            width={240}
            height={54}
            priority
            className="h-9 w-auto object-contain select-none"
          />
        </Link>

        {/* The current section is a soft red pill */}
        <nav aria-label="Main" className="hidden lg:flex flex-1 items-center gap-2">
          {navItems.map((item) => {
            const isActive = isCurrentActive(item.href);

            return (
              <Link
                key={item.label}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={pillTab(isActive)}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="hidden lg:flex items-center gap-4">
          <Link
            href="/profile"
            className={`flex items-center gap-2 text-sm hover:text-stone-950 ${
              pathname === "/profile" ? "text-stone-950 font-semibold" : "text-stone-600"
            }`}
          >
            <span className="w-8 h-8 rounded-full overflow-hidden bg-stone-100 border border-line flex items-center justify-center shrink-0">
              {avatar}
            </span>
            <span>{roleDisplay} profile</span>
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="text-sm text-stone-600 hover:text-[#DE0808] cursor-pointer"
          >
            Log out
          </button>
        </div>

        {/* Phones: avatar and menu button */}
        <div className="flex lg:hidden items-center gap-2">
          <Link
            href="/profile"
            aria-label="My profile"
            className="w-9 h-9 rounded-full overflow-hidden bg-stone-100 border border-line flex items-center justify-center"
          >
            {avatar}
          </Link>

          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="p-2 rounded-xl text-stone-800 hover:bg-stone-100 cursor-pointer"
            aria-label="Toggle Navigation Menu"
            aria-expanded={isMobileMenuOpen}
          >
            {isMobileMenuOpen ? <XIcon className="w-6 h-6" aria-hidden="true" /> : <ListIcon className="w-6 h-6" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {isMobileMenuOpen && (
        <div data-animate="menu" className="lg:hidden border-t border-stone-200 bg-white px-4 py-2">
          {navItems.map((item) => {
            const isActive = isCurrentActive(item.href);

            return (
              <Link
                key={item.label}
                href={item.href}
                onClick={() => setIsMobileMenuOpen(false)}
                aria-current={isActive ? "page" : undefined}
                className={`block rounded-xl px-3 py-3 text-sm ${
                  isActive
                    ? "bg-brand-soft text-brand-ink font-semibold"
                    : "text-stone-700"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => {
              setIsMobileMenuOpen(false);
              handleLogout();
            }}
            className="block w-full border-t border-stone-200 px-3 py-3 text-left text-sm text-stone-700 cursor-pointer"
          >
            Log out
          </button>
        </div>
      )}
    </header>
  );
}

import type { Metadata } from "next";
import { connection } from "next/server";
import localFont from "next/font/local";
import Navbar from "@/components/Navbar";
import PageMotion from "@/components/motion/PageMotion";
import ConfirmDialog from "@/components/ConfirmDialog";
import "./globals.css";

const geist = localFont({
  src: "./fonts/geist-latin.woff2",
  weight: "100 900",
  variable: "--font-geist",
  display: "swap",
});

export const metadata: Metadata = {
  title: "CFSS - Strategy First Room Scheduling",
  description: "Automated Classroom & Facility Scheduling System",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Render every page per request: the script nonce in src/proxy.ts changes
  // each time, so pages cannot be built in advance.
  await connection();

  return (
    <html lang="en" className={`light ${geist.variable}`} style={{ colorScheme: "light" }}>
      <body className="min-h-screen bg-paper text-stone-900 flex flex-col antialiased">
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[60] focus:rounded-xl focus:bg-stone-950 focus:px-3 focus:py-2 focus:text-sm focus:text-white"
        >
          Skip to content
        </a>
        <PageMotion />
        <Navbar />
        <main id="content" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </main>
        <ConfirmDialog />
      </body>
    </html>
  );
}

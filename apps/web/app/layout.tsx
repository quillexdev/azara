import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";
import { settings } from "@/lib/config.ts";
import { parseTheme, THEME_COOKIE } from "@/lib/theme.ts";
import { grotesk, spline } from "./fonts.ts";
import "./globals.css";

const DESCRIPTION = "Azara splits a project's revenue among its holders on Robinhood Chain. Anyone can recompute every payout.";

export const metadata: Metadata = {
  metadataBase: new URL(settings.siteUrl),
  title: { default: "Azara: revenue payouts anyone can recompute", template: "%s · Azara" },
  description: DESCRIPTION,
  applicationName: "Azara",
  openGraph: { type: "website", siteName: "Azara", locale: "en_US" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f6f3" },
    { media: "(prefers-color-scheme: dark)", color: "#0c1712" },
  ],
};

/**
 * Reading a cookie here makes every page dynamic, which the nonce of the CSP needs: a page that
 * was rendered during the build would carry scripts without one. Data is cached, never HTML.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html className={cx(grotesk.variable, spline.variable, "font-sans")} data-theme={theme ?? undefined} lang="en">
      <body>{children}</body>
    </html>
  );
}

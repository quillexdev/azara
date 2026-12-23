import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AlertIcon } from "@/components/ui/icons.tsx";
import { Toaster } from "@/components/ui/toaster.tsx";
import { SETTINGS_MISMATCH } from "@/lib/errors.ts";
import { getSite, isClosed } from "@/lib/site.ts";
import { parseTheme, THEME_COOKIE } from "@/lib/theme.ts";
import { AutoRefresh } from "./auto-refresh.tsx";
import { Footer } from "./footer.tsx";
import { Header } from "./header.tsx";
import { SiteNotice } from "./site-notice.tsx";
import { SiteProvider } from "./site-provider.tsx";
import { WalletDialog } from "./wallet-dialog.tsx";

/** What surrounds every page. */
export async function Shell({ children }: { children: ReactNode }) {
  const [{ config, isMismatched, transactionsOff }, closed, jar] = await Promise.all([getSite(), isClosed(), cookies()]);
  const isReady = config?.contractsReady ?? false;
  const factory = isReady && !isMismatched && config !== null ? config.factory : null;
  return (
    <SiteProvider config={config} transactionsOff={transactionsOff}>
      <a
        className="sr-only rounded-control bg-leaf px-4 py-3 font-medium text-on-leaf focus:not-sr-only focus:absolute focus:top-3 focus:left-4 focus:z-50"
        href="#main"
      >
        Skip to content
      </a>
      <div className="flex min-h-dvh flex-col">
        {isMismatched && (
          <p className="bg-danger text-bg" role="alert">
            <span className="page-width flex gap-2 py-3 font-medium">
              <AlertIcon className="mt-0.5" />
              {SETTINGS_MISMATCH}
            </span>
          </p>
        )}
        {config !== null && config.notice !== null && <SiteNotice notice={config.notice} />}
        <Header isClosed={closed} />
        <main className="flex-1 outline-none" id="main" tabIndex={-1}>
          {children}
        </main>
        <Footer factory={factory} isClosed={closed} theme={parseTheme(jar.get(THEME_COOKIE)?.value)} />
      </div>
      {!closed && <WalletDialog />}
      <Toaster />
      {!isReady && <AutoRefresh />}
    </SiteProvider>
  );
}

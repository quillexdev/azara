"use client";

import type { Notice } from "@azara/protocol/api";
import { useEffect, useState } from "react";
import { AlertIcon } from "@/components/ui/icons.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { settings } from "@/lib/config.ts";

/** Short enough for every open page to show a notice within a minute. */
const ASK_EVERY_MS = 45_000;
const TIMEOUT_MS = 8_000;

/**
 * What Azara has to tell everybody at the moment, for example during an incident. `ops notice` writes
 * it. The frame is always there, so that a screen reader reads out a notice that appears later.
 */
export function SiteNotice({ first }: { first: Notice | null }) {
  const notice = useNotice(first);
  return (
    <div aria-live="polite">
      {notice !== null && (
        <aside aria-labelledby="site-notice" className="border-b-2 border-warn bg-surface">
          <div className="page-width grid gap-1 py-4">
            <p className="flex gap-2 font-medium text-warn" id="site-notice">
              <AlertIcon className="mt-0.5" />
              Notice from Azara
            </p>
            <p className="max-w-reading wrap-anywhere">{notice.text}</p>
            <p className="text-15 text-muted">
              <Moment at={notice.since} />
            </p>
          </div>
        </aside>
      )}
    </div>
  );
}

/** Following a link doesn't render the shell again, so a page asks for itself as long as somebody looks at it. */
function useNotice(first: Notice | null): Notice | null {
  const [latest, setLatest] = useState<Notice | null>();
  useEffect(() => {
    const end = new AbortController();
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      readNotice(end.signal).then(setLatest, () => {
        // What is known stays until there is an answer.
      });
    };
    const timer = setInterval(ask, ASK_EVERY_MS);
    // A page in the background doesn't ask, and catches up when somebody comes back to it.
    document.addEventListener("visibilitychange", ask, { signal: end.signal });
    return () => {
      end.abort();
      clearInterval(timer);
    };
  }, []);
  return latest === undefined ? first : latest;
}

/** Without `lib/api.ts`, which would add its schemas to the scripts of every page. */
async function readNotice(signal: AbortSignal): Promise<Notice | null> {
  const answer = await fetch(`${settings.apiUrl}/v1/config`, {
    cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  const { notice } = (await answer.json()) as { notice?: Partial<Notice> | null };
  if (notice === null) return null;
  if (typeof notice?.text !== "string" || typeof notice.since !== "number") throw new Error("the API has sent no notice");
  return { text: notice.text, since: notice.since };
}

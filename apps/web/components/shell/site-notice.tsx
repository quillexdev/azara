import type { Notice } from "@azara/protocol/api";
import { AlertIcon } from "@/components/ui/icons.tsx";
import { Moment } from "@/components/ui/moment.tsx";

/** What Azara has to tell everybody at the moment, for example during an incident. `ops notice` writes it. */
export function SiteNotice({ notice: { text, since } }: { notice: Notice }) {
  return (
    <aside aria-labelledby="site-notice" className="border-b-2 border-warn bg-surface">
      <div className="page-width grid gap-1 py-4">
        <p className="flex gap-2 font-medium text-warn" id="site-notice">
          <AlertIcon className="mt-0.5" />
          Notice from Azara
        </p>
        <p className="max-w-reading wrap-anywhere">{text}</p>
        <p className="text-15 text-muted">
          <Moment at={since} />
        </p>
      </div>
    </aside>
  );
}

"use client";

import type { DistributorResponse } from "@azara/protocol/api";
import { useNow } from "@/lib/use-now.ts";
import { useSite } from "@/lib/use-site.ts";
import { periodEndText } from "./period-end.ts";

export function PeriodEndLine({ distributor }: { distributor: DistributorResponse }) {
  const { config } = useSite();
  const now = useNow();
  const text = now === null ? null : periodEndText(distributor, config, now);
  return text === null ? null : <p className="max-w-measure">{text}</p>;
}

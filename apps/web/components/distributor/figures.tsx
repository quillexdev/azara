import type { DistributorResponse } from "@azara/protocol/api";
import { Amount } from "@/components/ui/amount.tsx";

/** Where everything is that has ever arrived. */
export function Figures({ distributor: { totals, asset } }: { distributor: DistributorResponse }) {
  const figures = [
    { label: "Received", value: totals.received },
    { label: "Paid out", value: totals.claimed },
    { label: "Waiting to be claimed", value: totals.waiting },
    { label: "Available for the next epoch", value: totals.available },
  ];
  return (
    <section aria-labelledby="funds">
      <h2 className="sr-only" id="funds">
        Funds
      </h2>
      <dl className="grid grid-cols-1 gap-x-12 gap-y-6 border-y border-line py-6 sm:grid-cols-2 lg:grid-cols-4 lg:gap-0 lg:divide-x lg:divide-line">
        {figures.map(({ label, value }) => (
          <div className="flex min-w-0 flex-col-reverse justify-end gap-1 lg:px-6 lg:first:pl-0 lg:last:pr-0" key={label}>
            <dt className="text-15 text-muted">{label}</dt>
            <dd className="text-28 font-bold">
              <Amount asset={asset} value={value} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

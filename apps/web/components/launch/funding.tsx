"use client";

import { Fact, Facts } from "@/components/status/report.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { CheckIcon, CopyIcon } from "@/components/ui/icons.tsx";
import { QrCode } from "@/components/ui/qr-code.tsx";
import { withChecksum } from "@/lib/address.ts";
import { useCopy } from "@/lib/use-copy.ts";
import type { Network } from "./networks.ts";
import type { Funding } from "./next-step.ts";

type Props = { funding: Funding; network: Network };

/** The address that the launch waits for, big enough to compare with what a wallet shows. */
export function FundingAddress({ funding: { address, balance, missing, costs }, network: { name, chainId, unit, explorerUrl, faucetUrl } }: Props) {
  const whole = withChecksum(address);
  const { copied, copy } = useCopy(whole, true);
  return (
    <div className="mt-4 grid gap-8 border-t border-line pt-8 lg:grid-cols-[1fr_auto] lg:gap-12">
      <div className="grid content-start gap-6">
        <p className="max-w-[21ch] font-mono text-21 break-all md:max-w-none xl:text-28">{whole}</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <Button className="min-w-44" onClick={copy}>
            {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
            <span aria-live="polite">{copied ? "Copied" : "Copy address"}</span>
          </Button>
          {faucetUrl !== null && (
            <ExternalLink className="py-2.5" href={faucetUrl}>
              Open the faucet
            </ExternalLink>
          )}
          {explorerUrl !== null && (
            <ExternalLink className="py-2.5" href={`${explorerUrl}/address/${address}`}>
              See it in the explorer
            </ExternalLink>
          )}
        </div>
        <Facts>
          <Fact label="Network">{name}</Fact>
          <Fact label="Chain ID">{chainId}</Fact>
          <Fact label="Balance now">{`${balance} ${unit}`}</Fact>
          <Fact label="Still missing">
            <span className="font-medium">{`${missing} ${unit}`}</span>
          </Fact>
        </Facts>
      </div>
      <QrCode className="size-52" label="Funding address as a QR code" text={whole} />
      <div className="grid gap-4 lg:col-span-2">
        <h2 className="text-17 font-medium">What it pays for</h2>
        <dl className="grid gap-x-8 gap-y-6 border-t border-line pt-4 text-15 sm:grid-cols-2 lg:grid-cols-4">
          {costs.map(({ label, amount }) => (
            <div className="grid gap-1" key={label}>
              <dt className="text-muted">{label}</dt>
              <dd>{`${amount} ${unit}`}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

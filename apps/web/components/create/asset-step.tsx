"use client";

import { ZERO_ADDRESS } from "@azara/protocol";
import type { ConfigResponse } from "@azara/protocol/api";
import { RadioGroup } from "@/components/ui/field.tsx";
import { amountText } from "@/lib/format.ts";
import type { StepProps } from "./wizard.tsx";

export function AssetStep({ entries, onChange, problems, assets }: StepProps & { assets: ConfigResponse["assets"] }) {
  return (
    <RadioGroup
      choices={assets.map(({ address, symbol, name, decimals, maxPool }) => ({
        value: address,
        label: symbol,
        description: `${address === ZERO_ADDRESS ? "The currency of the network itself" : `${name}, an ERC-20 token`}. One epoch pays out at most ${amountText(maxPool, decimals).exact} ${symbol}.`,
      }))}
      error={problems.asset}
      help="They are paid in rounds. Each round is called an epoch."
      legend="Which asset will recipients get?"
      name="asset"
      // Amounts of another asset would mean something else.
      onChange={(asset) => { onChange({ asset, policy: { ...entries.policy, minPool: null, minAmount: null } }); }}
      value={entries.asset}
    />
  );
}

"use client";

import type { Address } from "@azara/protocol";
import type { PreflightResponse } from "@azara/protocol/api";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/field.tsx";
import { CheckIcon, Spinner } from "@/components/ui/icons.tsx";
import { explorer } from "@/lib/config.ts";
import { PREFLIGHT_TEXT } from "@/lib/errors.ts";
import { bpsText, countOf } from "@/lib/format.ts";
import { readAddresses } from "@/lib/policy-form/lines.ts";
import { LineProblems } from "./line-problems.tsx";
import type { PolicyFieldsProps } from "./recipients-fields.tsx";
import type { TokenCheck } from "./use-token-check.ts";

/** The token whose holders get paid, what Azara knows about it, and which addresses are left out. */
export function HolderFields({ entries, onChange, problems, tokenCheck }: PolicyFieldsProps & { tokenCheck: TokenCheck }) {
  const { check } = tokenCheck;
  const [reason] = check?.reasons ?? [];
  const picked = entries.picked ?? check?.contracts.filter(({ isBurn }) => isBurn).map(({ address }) => address) ?? [];
  const pick = (address: Address, isExcluded: boolean) => {
    onChange({ picked: isExcluded ? [...picked, address] : picked.filter((other) => other !== address) });
  };
  return (
    <>
      <div className="grid gap-3">
        <Field
          error={reason === undefined ? problems.token : PREFLIGHT_TEXT[reason]}
          help="It works for ERC-20 tokens whose balances change only through transfers."
          label="Token address"
        >
          {(control) => (
            <Input
              {...control}
              isMono
              // Whoever was left out of the last token has nothing to do with this one.
              onChange={(event) => { onChange({ token: event.target.value, picked: null }); }}
              placeholder="0x"
              spellCheck={false}
              value={entries.token}
            />
          )}
        </Field>
        <CheckStatus tokenCheck={tokenCheck} />
      </div>
      {check?.eligible === true && check.token !== null && (
        <>
          <Contracts check={check} onPick={pick} picked={picked} symbol={check.token.symbol} token={check.token.address} />
          <div className="grid gap-3">
            <Field
              error={problems.excluded}
              help="Optional. One address per line, for example a treasury or a vesting contract. The distributor itself never gets a share."
              label="More addresses to exclude"
            >
              {(control) => (
                <Textarea {...control} isMono onChange={(event) => { onChange({ excluded: event.target.value }); }} rows={3} spellCheck={false} value={entries.excluded} />
              )}
            </Field>
            {problems.excluded !== undefined && <LineProblems problems={readAddresses(entries.excluded).problems} />}
          </div>
        </>
      )}
    </>
  );
}

function CheckStatus({ tokenCheck: { address, check, isChecking, isSlow, problem, checkAgain } }: { tokenCheck: TokenCheck }) {
  if (problem !== null) return <ErrorState explanation={problem} onRetry={checkAgain} />;
  return (
    <div aria-live="polite" className="max-w-measure text-15 empty:absolute">
      {address !== null && isChecking && (
        <p className="flex gap-2">
          <Spinner />
          {isSlow ? "Still reading this token's history. For an old or busy token, this can take a while." : "Checking this token. This can take up to 45 seconds."}
        </p>
      )}
      {check?.eligible === true && check.token !== null && (
        <p className="flex gap-2">
          <CheckIcon className="text-leaf" />
          <span className="wrap-anywhere">
            {check.token.name} ({check.token.symbol})
            {check.transfers24h !== null && `, ${countOf(check.transfers24h, "transfer")} in the last 24 hours`}
          </span>
        </p>
      )}
    </div>
  );
}

type ContractsProps = {
  check: PreflightResponse;
  token: Address;
  symbol: string;
  picked: readonly Address[];
  onPick: (address: Address, isExcluded: boolean) => void;
};

/** Contracts among the holders. Azara picks none of them, except for addresses that nobody can use. */
function Contracts({ check: { contracts, contractsAmong }, token, symbol, picked, onPick }: ContractsProps) {
  const holders = explorer.holders(token);
  return (
    <fieldset className="grid min-w-0 grid-cols-1 gap-3">
      <legend className="mb-2 max-w-measure font-medium text-pretty wrap-anywhere">
        {contracts.length === 0
          ? `None of the largest holders of ${symbol} that Azara looked at is a contract.`
          : `These contracts hold ${symbol}. Exclude the ones that shouldn't get paid, such as liquidity pools.`}
      </legend>
      {contracts.length > 0 && (
        <ul className="divide-y divide-line border-y border-line">
          {contracts.map(({ address, name, shareOfSupplyBps, isBurn }) => (
            <li className="flex flex-wrap items-center justify-between gap-x-6 py-1" key={address}>
              <Checkbox checked={picked.includes(address)} className="min-w-0" onChange={(event) => { onPick(address, event.target.checked); }}>
                <span className="font-medium wrap-anywhere">{isBurn ? "Burn address" : (name ?? "Unnamed contract")}</span>{" "}
                <span className="text-muted">{shareOfSupplyBps === 0 ? "less than 0.01%" : bpsText(shareOfSupplyBps)} of the supply</span>
              </Checkbox>
              <AddressChip address={address} className="max-sm:pl-8" label="Contract" />
            </li>
          ))}
        </ul>
      )}
      {contractsAmong === "active-accounts" && (
        <p className="max-w-measure text-15 text-muted wrap-anywhere">
          Contracts that didn&apos;t move {symbol} in the last 24 hours are missing from this list.
          {holders !== null && <> Look for them among <ExternalLink href={holders}>all holders</ExternalLink>.</>}
          {" "}Add the ones that shouldn&apos;t get paid below.
        </p>
      )}
    </fieldset>
  );
}

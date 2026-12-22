"use client";

import { useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { Field, Textarea } from "@/components/ui/field.tsx";
import { amountText, bpsText, countOf, countText } from "@/lib/format.ts";
import { readRecipients } from "@/lib/policy-form/policy.ts";
import { LineProblems } from "./line-problems.tsx";
import type { PolicyFieldsProps } from "./recipients-fields.tsx";

/** 500 lines of `address, share` have about 30 KB. */
const LARGEST_FILE = 200_000;
const ROWS_AT_FIRST = 5;

/** The recipients of a fixed list, pasted or uploaded, and what each of them gets. */
export function ListFields({ entries, onChange, problems }: PolicyFieldsProps) {
  const file = useRef<HTMLInputElement>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const reading = useMemo(() => readRecipients(entries.shares), [entries.shares]);

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const [chosen] = event.target.files ?? [];
    event.target.value = ""; // the same file can be chosen again after it was corrected
    if (chosen === undefined) return;
    if (chosen.size > LARGEST_FILE) {
      setFileProblem("This file is too large for a list of recipients.");
      return;
    }
    const text = await chosen.text().catch(() => null);
    setFileProblem(text === null ? "This file can't be read." : null);
    if (text !== null) onChange({ shares: text });
  };

  return (
    <div className="grid gap-4">
      <Field
        error={fileProblem ?? problems.shares}
        help="One recipient per line: the address, a comma, and the share. Shares are whole numbers, so 1 and 3 give a quarter and three quarters."
        label="Recipients and shares"
      >
        {(control) => (
          <Textarea
            {...control}
            isMono
            onChange={(event) => { setFileProblem(null); onChange({ shares: event.target.value }); }}
            placeholder="0x…, 60"
            rows={8}
            spellCheck={false}
            value={entries.shares}
            wrap="off"
          />
        )}
      </Field>
      {problems.shares !== undefined && <LineProblems problems={reading.problems} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button onClick={() => { file.current?.click(); }} variant="secondary">Upload CSV</Button>
        <input accept=".csv,.txt,text/csv,text/plain" aria-label="CSV file" className="hidden" onChange={(event) => void upload(event)} ref={file} type="file" />
        <p aria-live="polite" className="text-15 text-muted empty:hidden">
          {reading.shares.length > 0 && countOf(reading.shares.length, "recipient")}
          {reading.shares.length > 0 && reading.problems.length > 0 && `, and ${countOf(reading.problems.length, "line needs", "lines need")} attention`}
        </p>
      </div>
      {reading.problem === null && <SharesTable shares={reading.shares} sum={reading.sum} />}
    </div>
  );
}

function partText(share: bigint, sum: bigint): string {
  const bps = Number((share * 10_000n) / sum);
  return bps === 0 ? "<0.01%" : bpsText(bps);
}

function SharesTable({ shares, sum }: Pick<ReturnType<typeof readRecipients>, "shares" | "sum">) {
  const [showsAll, setShowsAll] = useState(false);
  const largestFirst = [...shares].sort((a, b) => Number(BigInt(b.share) > BigInt(a.share)) - Number(BigInt(a.share) > BigInt(b.share)));
  return (
    <div className="grid justify-items-start gap-4">
      <DataTable
        caption="Recipients and their parts"
        columns={[
          { header: "Recipient", isTitle: true, cell: ({ account }) => <span className="font-mono break-all">{account}</span> },
          { header: "Share", isNumber: true, cell: ({ share }) => amountText(share, 0).short },
          { header: "Part of the pool", isNumber: true, cell: ({ share }) => partText(BigInt(share), sum) },
        ]}
        rowKey={({ account }) => account}
        rows={showsAll ? largestFirst : largestFirst.slice(0, ROWS_AT_FIRST)}
      />
      {!showsAll && shares.length > ROWS_AT_FIRST && (
        <Button onClick={() => { setShowsAll(true); }} variant="secondary">Show all {countText(shares.length)} recipients</Button>
      )}
    </div>
  );
}

import type { Asset } from "@azara/protocol/api";
import { Field, Input, Select } from "@/components/ui/field.tsx";
import { SearchForm } from "@/components/ui/search-form.tsx";
import { shortAddress } from "@/lib/address.ts";
import { PAGES } from "@/lib/pages.ts";
import { directorySearch, MOST_LETTERS } from "./directory-query.ts";
import type { DirectoryQuery } from "./directory-query.ts";

type Props = {
  query: DirectoryQuery;
  /** From `directoryAnswer`. */
  answer: string | null;
  /** The assets that Azara has checked. Empty while the API is silent. */
  assets: readonly Asset[];
};

/** On a phone each field has a line of its own. Side by side, "Most claimed" needs a window of 400 px. */
export function DirectoryFilters({ query, answer, assets }: Props) {
  const { q, asset, sort } = query;
  const isUnknown = asset !== undefined && assets.every(({ address }) => address !== asset);
  return (
    <SearchForm
      action={PAGES.explore}
      answer={answer}
      className="grid items-end gap-4 min-[25rem]:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_11rem_11rem_auto]"
      label="Distributors"
      shown={directorySearch(query)}
      submit="Search"
    >
      <Field className="min-[25rem]:col-span-2 lg:col-span-1" label="Name, token symbol or address">
        {(control) => <Input {...control} defaultValue={q} maxLength={MOST_LETTERS} name="q" spellCheck={false} type="search" />}
      </Field>
      <Field label="Asset">
        {(control) => (
          <Select {...control} defaultValue={asset ?? ""} name="asset">
            <option value="">All assets</option>
            {assets.map(({ address, symbol }) => (
              <option key={address} value={address}>
                {symbol}
              </option>
            ))}
            {isUnknown && <option value={asset}>{shortAddress(asset)}</option>}
          </Select>
        )}
      </Field>
      <Field label="Order">
        {(control) => (
          <Select {...control} defaultValue={sort === "recent" ? "" : sort} name="sort">
            <option value="">Newest</option>
            <option value="claimed">Most claimed</option>
          </Select>
        )}
      </Field>
    </SearchForm>
  );
}

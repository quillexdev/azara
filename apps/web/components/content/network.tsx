// What the texts of content/ say about the network and this website, and code with such values in it.
// See content/README.md. All of it comes from the settings of this build.
import { Fragment } from "react";
import type { ReactNode } from "react";
import { CodeBlock } from "@/components/ui/code-block.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { chain } from "@/lib/chain.ts";
import { settings } from "@/lib/config.ts";
import { getSite } from "@/lib/site.ts";
import { factoryOf, fillIn, placeholdersOf } from "./values.ts";

/** Lets a phone break an address after a dot or a slash, instead of anywhere. The host stays behind its https://. */
export function Breakable({ text }: { text: string }) {
  return text.split(/(?<=\.|[^/]\/)(?=[^./])/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

export const ChainName = () => chain.name;
export const ChainId = () => String(chain.id);
export const RpcUrl = () => <Breakable text={settings.rpcUrl} />;
export const ApiUrl = () => <Breakable text={settings.apiUrl} />;
export const SiteUrl = () => <Breakable text={settings.siteUrl} />;

function UrlLink({ url }: { url: string }) {
  return (
    <ExternalLink href={url}>
      <Breakable text={url} />
    </ExternalLink>
  );
}

export const ExplorerUrl = () => (settings.explorerUrl === null ? "not available" : <UrlLink url={settings.explorerUrl} />);
export const RepoUrl = () => <UrlLink url={settings.repoUrl} />;

export function RepoLink({ path, children }: { path: string; children: ReactNode }) {
  return <ExternalLink href={`${settings.repoUrl}${path}`}>{children}</ExternalLink>;
}

/** Stands for `<CodeBlock language="…" title="…">` in a text. */
export async function CodeWithValues({ title, children }: { title: string; children: string }) {
  const values = placeholdersOf(factoryOf(await getSite()));
  return (
    <div className="my-6">
      <CodeBlock code={fillIn(children, values)} label={title} />
    </div>
  );
}

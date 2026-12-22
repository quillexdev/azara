// The image that social networks show for a link: what the page is about, beside a white sheet with
// the branch of its epoch. The library that draws it knows neither classes nor tokens, so this file
// and the opengraph-image.tsx files are the only ones with style attributes.
//
//   export const alt = "…";
//   export const size = OG_SIZE;
//   export const contentType = "image/png";
//   export default async function Image({ params }: …) {
//     return drawOgImage({ title, facts: [{ label: "Pool", value: "16.8 ETH" }], branch: branchOf(epoch, payouts.items) });
//   }
//
// A text of somebody else has to pass `isDrawable` of lib/og/cards.ts first.
import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { Branch } from "@/components/branch/branch.ts";
import { LEAF_PATH, VEINS_PATH, VIEW } from "@/components/branch/geometry.ts";
import { MARK, NAME } from "@/components/ui/logo-paths.ts";

export const OG_SIZE = { width: 1_200, height: 630 };
/** What the sheet leaves for the text beside it. */
const TEXT_WIDTH = 544;
/** Many servers ask for the image of a popular link at the same time. They can share one for some minutes. */
const CACHING = "public, max-age=0, s-maxage=300";

/** The light theme of app/globals.css. */
const COLOUR = { bg: "#f2f6f3", surface: "#ffffff", ink: "#10231b", muted: "#4c6157", line: "#d5e0d9", leaf: "#17603d" };

// The library reads neither the woff2 files of next/font nor variable fonts.
const [regular, bold] = await Promise.all([
  readFile(join(process.cwd(), "assets/fonts/SchibstedGrotesk-Regular.ttf")),
  readFile(join(process.cwd(), "assets/fonts/SchibstedGrotesk-Bold.ttf")),
]);

type Props = {
  title: string;
  /** Up to three figures below the title. */
  facts?: readonly { label: string; value: string }[];
  /** Without one, the sheet shows the logo. */
  branch?: Branch | null;
};

export function drawOgImage({ title, facts = [], branch = null }: Props): ImageResponse {
  const fontSize = title.length > 60 ? 46 : title.length > 40 ? 56 : 72;
  return new ImageResponse(
    (
      <div style={{ display: "flex", width: "100%", height: "100%", padding: 60, gap: 56, background: COLOUR.bg, color: COLOUR.ink }}>
        <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
          <Drawing height={64} viewBox="0 0 98 32" width={196}>{LOGO}</Drawing>
          <div style={{ marginTop: "auto", fontSize, fontWeight: 700, lineHeight: 1.1, letterSpacing: "-0.015em", wordBreak: "break-word" }}>
            {title}
          </div>
          {facts.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", columnGap: 36, rowGap: 12, marginTop: 32 }}>
              {facts.map(({ label, value }) => (
                <div key={label} style={{ display: "flex", flexDirection: "column" }}>
                  <div style={{ fontSize: 22, color: COLOUR.muted }}>{label}</div>
                  <div style={{ maxWidth: TEXT_WIDTH, fontSize: 28, wordBreak: "break-word" }}>{value}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div
          style={{
            display: "flex", alignItems: "center", justifyContent: "center", width: 480, background: COLOUR.surface,
            border: `1px solid ${COLOUR.line}`, borderRadius: 8,
          }}
        >
          {branch === null || branch.leaves.length === 0 ? (
            <Drawing height={300} viewBox="0 0 32 32" width={300}>{`<path d="${MARK}" fill="${COLOUR.leaf}"/>`}</Drawing>
          ) : (
            <Drawing height={429} viewBox={`0 0 ${VIEW.width} ${VIEW.height}`} width={460}>{drawBranch(branch)}</Drawing>
          )}
        </div>
      </div>
    ),
    {
      ...OG_SIZE,
      headers: { "cache-control": CACHING },
      fonts: [
        { name: "Schibsted Grotesk", data: regular, weight: 400 },
        { name: "Schibsted Grotesk", data: bold, weight: 700 },
      ],
    },
  );
}

const LOGO = `<path d="${MARK}" fill="${COLOUR.leaf}"/><path d="${NAME}" fill="${COLOUR.ink}" fill-rule="evenodd" transform="translate(38 8) scale(.8)"/>`;

function Drawing({ children, viewBox, width, height }: { children: string; viewBox: string; width: number; height: number }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}">${children}</svg>`;
  return <img alt="" height={height} src={`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`} width={width} />;
}

/** The same drawing as BranchView, in its state at rest. Lines get thinner here to make up for the scale. */
function drawBranch({ leaves, stem, twigs, stalks }: Branch): string {
  const { leaf, muted, surface } = COLOUR;
  return [
    ...twigs.map(({ path, width }) => `<path d="${path}" stroke="${muted}" stroke-width="${width}" stroke-linecap="round"/>`),
    `<path d="${stalks}" stroke="${muted}" stroke-width="1.5"/><path d="${stem}" fill="${muted}"/>`,
    ...leaves.map(
      ({ x, y, angle, length, isClaimed }) =>
        `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${length})" fill="none">` +
        `<path d="${LEAF_PATH}" fill="${isClaimed ? leaf : surface}" stroke="${leaf}" stroke-width="${1.5 / length}"/>` +
        `<path d="${VEINS_PATH}" stroke="${isClaimed ? surface : leaf}" stroke-opacity="0.5" stroke-width="${1 / length}"/></g>`,
    ),
  ].join("");
}

// The image that social networks show for a link: what the page is about, beside a white sheet with
// the branch of its epoch. Without a branch, the text has the whole width. The library that draws it
// knows neither classes nor tokens, so this file and the opengraph-image.tsx files are the only ones
// with style attributes.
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
import { addressAtEnd, titleStyle } from "./og/title.ts";

export const OG_SIZE = { width: 1_200, height: 630 };
/** In px. The length of a title decides which of its three sizes it gets. */
const BESIDE_SHEET = { width: 544, short: 72, medium: 56, long: 46, label: 22, value: 28 };
const WHOLE_WIDTH = { width: 1_080, short: 104, medium: 88, long: 72, label: 26, value: 36 };
/** Many servers ask for the image of a popular link at the same time. They can share one for some minutes. */
const CACHING = "public, max-age=0, s-maxage=300";

/** The light theme of app/globals.css. */
const COLOUR = { bg: "#f2f6f3", surface: "#ffffff", ink: "#10231b", muted: "#4c6157", line: "#d5e0d9", leaf: "#17603d" };

/** For addresses, as on the pages. */
const MONO = "Spline Sans Mono";

// The library reads neither the woff2 files of next/font nor variable fonts.
const [regular, bold, monoRegular, monoMedium] = await Promise.all([
  readFile(join(process.cwd(), "assets/fonts/SchibstedGrotesk-Regular.ttf")),
  readFile(join(process.cwd(), "assets/fonts/SchibstedGrotesk-Bold.ttf")),
  readFile(join(process.cwd(), "assets/fonts/SplineSansMono-Regular.ttf")),
  readFile(join(process.cwd(), "assets/fonts/SplineSansMono-Medium.ttf")),
]);

type Props = {
  title: string;
  /** The address below the title. Without one, it can be the end of the title. */
  note?: string | null;
  /** Up to three figures. */
  facts?: readonly { label: string; value: string }[];
  branch?: Branch | null;
};

export function drawOgImage({ title, note = null, facts = [], branch = null }: Props): ImageResponse {
  const drawn = branch === null || branch.leaves.length === 0 ? null : branch;
  const sizes = drawn === null ? WHOLE_WIDTH : BESIDE_SHEET;
  const address = note === null ? addressAtEnd(title) : null;
  return new ImageResponse(
    (
      <div style={{ display: "flex", width: "100%", height: "100%", padding: 60, gap: 56, background: COLOUR.bg, color: COLOUR.ink }}>
        <div style={{ display: "flex", flexDirection: "column", width: sizes.width }}>
          <Drawing height={64} viewBox="0 0 98 32" width={196}>{LOGO}</Drawing>
          {address === null ? (
            <div style={{ ...TITLE, display: "block", ...titleStyle(title, sizes) }}>{title}</div>
          ) : (
            <div style={{ ...TITLE, display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: "0.25em", fontSize: titleStyle(title, sizes).fontSize }}>
              <div>{title.slice(0, -address.length).trimEnd()}</div>
              <div style={{ fontFamily: MONO, fontWeight: 500, fontSize: "0.88em" }}>{address}</div>
            </div>
          )}
          {note !== null && <div style={{ marginTop: 12, fontFamily: MONO, fontSize: sizes.value, color: COLOUR.muted }}>{note}</div>}
          {facts.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", columnGap: 40, rowGap: 12, marginTop: 32 }}>
              {facts.map(({ label, value }) => (
                <div key={label} style={{ display: "flex", flexDirection: "column" }}>
                  <div style={{ fontSize: sizes.label, color: COLOUR.muted }}>{label}</div>
                  <div style={{ fontSize: sizes.value }}>{value}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        {drawn !== null && (
          <div
            style={{
              display: "flex", alignItems: "center", justifyContent: "center", width: 480, background: COLOUR.surface,
              border: `1px solid ${COLOUR.line}`, borderRadius: 8,
            }}
          >
            <Drawing height={429} viewBox={`0 0 ${VIEW.width} ${VIEW.height}`} width={460}>{drawBranch(drawn)}</Drawing>
          </div>
        )}
      </div>
    ),
    {
      ...OG_SIZE,
      headers: { "cache-control": CACHING },
      fonts: [
        { name: "Schibsted Grotesk", data: regular, weight: 400 },
        { name: "Schibsted Grotesk", data: bold, weight: 700 },
        { name: MONO, data: monoRegular, weight: 400 },
        { name: MONO, data: monoMedium, weight: 500 },
      ],
    },
  );
}

const TITLE = { marginTop: "auto", fontWeight: 700, lineHeight: 1.1, letterSpacing: "-0.015em" } as const;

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

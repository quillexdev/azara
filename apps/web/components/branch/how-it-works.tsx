// A client component for the reason given in icons.tsx.
"use client";

import { LEAF_PATH, VEINS_PATH, VIEW } from "./geometry.ts";
import { Plate } from "./plate.tsx";

/** From the ground up, in the words of the list on the home page. `y` is the height of the label. */
const STAGES = [
  { text: "Revenue arrives", y: 512, from: 176 },
  { text: "The period closes", y: 434, from: 142 },
  { text: "Two engines compute it", y: 304, from: 232 },
  { text: "The issuer reviews", y: 214, from: 156 },
  { text: "Recipients claim", y: 116, from: 254 },
];
const LABELS_FROM = 284;

/** One leaf for each engine, unequal like the pairs of an azara. */
const ENGINES = [
  { x: 86, y: 330, angle: -155, length: 80 },
  { x: 174, y: 330, angle: -28, length: 58 },
];
const RECIPIENTS = [
  { x: 142, y: 191, angle: -150, length: 86 },
  { x: 148, y: 162, angle: -25, length: 108 },
  { x: 156, y: 133, angle: -136, length: 100 },
  { x: 167, y: 106, angle: -32, length: 76 },
  { x: 180, y: 80, angle: -118, length: 60 },
  { x: 199, y: 52, angle: -46, length: 46 },
];

/** The way of a payout as one plant. It stands in while there is no epoch to draw, and has no figures. */
export function HowItWorks() {
  const story = STAGES.map(({ text }) => text.toLowerCase()).join(", ");
  return (
    <Plate label={<p className="text-15 text-muted">One epoch, from the ground up.</p>}>
      <svg aria-label={`One epoch as a plant, from the ground up: ${story}.`} className="aspect-15/14 w-full overflow-visible" role="img">
        <svg className="fill-none stroke-muted" strokeLinecap="round" viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}>
          <path d="M14 542C62 538 106 522 120 470M104 554C108 532 116 505 120 470M224 542C178 536 134 518 120 470" strokeWidth="2.5" />
          <path d="M120 472C121 444 123 416 127 392" strokeWidth="6" />
          <path d="M127 392C72 365 76 300 134 268C188 296 184 362 127 392Z" strokeWidth="3.5" />
          <path d="M134 268C136 248 137 232 139 214" strokeWidth="6" />
          <path d="M139 214C146 150 166 92 199 52" strokeWidth="3.5" />
          <path d="M108 436C117 440 128 439 137 433M126 215C134 220 144 219 152 213" strokeWidth="3" />
          <g className="stroke-line-strong" strokeWidth="1">
            {STAGES.map(({ text, y, from }) => (
              <path d={`M${from} ${y}H${LABELS_FROM - 10}`} key={text} />
            ))}
          </g>
          {[...ENGINES, ...RECIPIENTS].map(({ x, y, angle, length }) => (
            <g key={`${x} ${y}`} transform={`translate(${x} ${y}) rotate(${angle}) scale(${length})`}>
              <path className="fill-leaf stroke-none" d={LEAF_PATH} />
              <path className="stroke-surface opacity-50 [vector-effect:non-scaling-stroke]" d={VEINS_PATH} strokeWidth="1" />
            </g>
          ))}
        </svg>
        {STAGES.map(({ text, y }) => (
          <text
            className="fill-ink text-13 font-medium @min-[24rem]:text-15"
            dominantBaseline="central"
            key={text}
            x={`${(100 * LABELS_FROM) / VIEW.width}%`}
            y={`${(100 * y) / VIEW.height}%`}
          >
            {text}
          </text>
        ))}
      </svg>
    </Plate>
  );
}

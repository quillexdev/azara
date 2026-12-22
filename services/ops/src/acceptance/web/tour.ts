// W15 and W16: every page and every state that a page can be brought into, in both themes and four
// widths. What a program can see is checked here, and the pictures are for whoever looks at them.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { DOC_PAGES } from "../../../../../apps/web/content/docs/index.ts";
import { mustEqual } from "../check.ts";
import { PAGES } from "../content/crawl.ts";
import type { Notes } from "../runner.ts";
import { findOverflow, findViolations, settle, takePictures } from "./look.ts";
import { connect } from "./pages.ts";
import type { Web } from "./shared.ts";
import { BrowserWallet } from "./wallet.ts";

const WIDTHS = [360, 768, 1_280, 1_920];
/** The rules of axe depend on the theme, and on whether there is room for a table. */
const CHECKED_WIDTHS = [360, 1_280];
const HEIGHT = 900;
const THEMES = ["light", "dark"] as const;
const PAGES_FOLDER = "pages";

/** One page in one state. */
export type Stop = {
  /** Begins the names of its pictures. */
  name: string;
  path: string;
  status?: number;
  wallet?: BrowserWallet;
  /** Brings the page into the state. */
  act?: (page: Page) => Promise<void>;
  /** The picture shows the window and not the whole page, for example because of a dialog. */
  isWindow?: boolean;
};

export type Tour = {
  stops: number;
  pictures: number;
  overflow: string[];
  violations: string[];
  /** What could not be looked at. */
  failed: string[];
};

/** The name of a page as the name of a file. */
export const nameOf = (target: string): string => (target === "/" ? "home" : target.replace(/^\//, "").replaceAll(/[^a-zA-Z0-9]+/g, "-"));

/** Looks at every stop. One that can't be reached is tried once more. */
export async function takeTour({ folder, log, signal, visit }: Web, stops: readonly Stop[]): Promise<Tour> {
  const target = path.join(folder, PAGES_FOLDER);
  await mkdir(target, { recursive: true });
  const tour: Tour = { stops: stops.length, pictures: 0, overflow: [], violations: [], failed: [] };
  const look = async ({ name, path: address, status, wallet, act, isWindow = false }: Stop) => {
    const overflow: string[] = [];
    const violations = new Map<string, string[]>();
    let pictures = 0;
    await visit(`W16-${name}`, address, async (page) => {
      await act?.(page);
      for (const colorScheme of THEMES) {
        await page.emulateMedia({ colorScheme });
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: HEIGHT });
          await settle(page);
          const view = `${name}-${width}-${colorScheme}`;
          pictures += (await takePictures(page, target, view, isWindow)).length;
          const tooWide = await findOverflow(page);
          if (tooWide.length > 0) overflow.push(`${view}: ${tooWide.join(" | ")}`);
          if (!CHECKED_WIDTHS.includes(width)) continue;
          for (const violation of await findViolations(page)) violations.set(violation, [...(violations.get(violation) ?? []), view]);
        }
      }
    }, { visitor: { locale: "en-US", timezoneId: "UTC" }, ...(status === undefined ? {} : { status }), ...(wallet === undefined ? {} : { wallet }) });
    return { overflow, pictures, violations: [...violations].map(([violation, views]) => `${violation}, on ${views.join(" ")}`) };
  };
  await Promise.all(stops.map(async (stop) => {
    try {
      const seen = await look(stop).catch((error: unknown) => {
        signal.throwIfAborted();
        log.warn({ stop: stop.name, err: error }, "a page could not be looked at and is opened once more");
        return look(stop);
      });
      tour.pictures += seen.pictures;
      tour.overflow.push(...seen.overflow);
      tour.violations.push(...seen.violations);
    } catch (error) {
      signal.throwIfAborted();
      tour.failed.push(`${stop.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  return tour;
}

/** Everything that this environment has to show. */
export async function planTour(world: Web): Promise<Stop[]> {
  const { config, lab } = world;
  const { distributor, id, account } = await world.sample();
  const [, ...guides] = DOC_PAGES;
  const addresses = [
    ...PAGES, ...guides.map(({ slug }) => `/docs/${slug}`), ...(config.appEnv === "production" ? [] : ["/launch"]),
    "/explore?q=nothing-has-this-name", `/claim?address=${account}`, "/claim?address=0x12",
  ];
  const stops: Stop[] = [
    ...addresses.map((address) => ({ name: nameOf(address.replace(account, "with-payouts")), path: address })),
    { name: "distributor", path: `/d/${distributor}` },
    { name: "epoch", path: `/d/${distributor}/epochs/${id}` },
    { name: "manage-one", path: `/manage/${distributor}` },
    { name: "not-found", path: "/nothing-is-here", status: 404 },
    { name: "wallet-none", path: "/claim", isWindow: true, act: async (page) => {
      await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
      await page.getByRole("dialog").getByText("No wallet found.").waitFor();
    } },
  ];
  if (lab === null) return stops;
  const { wallet } = await lab.nextVisitor();
  const visitor = () => new BrowserWallet({ wallet, client: lab.client, chainId: config.chainId });
  return [
    ...stops,
    { name: "claim-connected", path: "/claim", wallet: visitor(), act: connect },
    { name: "wallet-connected", path: "/claim", wallet: visitor(), isWindow: true, act: async (page) => {
      await connect(page);
      await page.getByRole("banner").getByRole("button", { name: /^Your wallet/ }).click();
      await page.getByRole("dialog", { name: "Your wallet" }).waitFor();
    } },
  ];
}

/** W15 */
export async function breakNoRule(web: Web, { evidence }: Notes): Promise<void> {
  const tour = await web.tour();
  mustEqual("the pages that could not be opened", tour.failed, []);
  mustEqual("the rules of accessibility that a page breaks", tour.violations, []);
  evidence({ pages: tour.stops, widths: CHECKED_WIDTHS, themes: THEMES });
}

/** W16 */
export async function fitEveryScreen(web: Web, { evidence }: Notes): Promise<void> {
  const tour = await web.tour();
  mustEqual("the pages that could not be opened", tour.failed, []);
  mustEqual("the pages that scroll sideways", tour.overflow, []);
  evidence({ pages: tour.stops, pictures: tour.pictures, folder: path.join(web.folder, PAGES_FOLDER) });
}

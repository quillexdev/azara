// W15 and W16: every page and every state that a page can be brought into, in both themes and four
// widths. What a program can see is checked here, and the pictures are for whoever looks at them.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { getAddress } from "viem";
import { DOC_PAGES } from "../../../../../apps/web/content/docs/index.ts";
import { mustEqual } from "../check.ts";
import { PAGES } from "../content/crawl.ts";
import { changeOneByte } from "../faults/lies.ts";
import { NOWHERE } from "../runner.ts";
import type { Notes } from "../runner.ts";
import { claimLink } from "./claims.ts";
import { findOverflow, findViolations, settle, takePictures } from "./look.ts";
import { between } from "./outage.ts";
import { chooseFile, connect, expect, sectionOf } from "./pages.ts";
import { recompute, sendLedger } from "./recompute.ts";
import { newAddress, walletOf } from "./shared.ts";
import type { Lab, Web } from "./shared.ts";
import { passOn } from "./visits.ts";
import type { VisitOptions } from "./visits.ts";
import { answerTo, create, fieldOf, goOn, NOT_READ_YET, PROMISES, QUESTIONS } from "./wizard.ts";

const WIDTHS = [360, 768, 1_280, 1_920];
/** The rules of axe depend on the theme, and on whether there is room for a table. */
const CHECKED_WIDTHS = [360, 1_280];
const HEIGHT = 900;
const THEMES = ["light", "dark"] as const;
const PAGES_FOLDER = "pages";

/** One page in one state. */
export type Stop = Pick<VisitOptions, "status" | "wallet" | "intercept" | "expected"> & {
  /** Begins the names of its pictures. */
  name: string;
  path: string;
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
  /** Why a page had to be opened a second time. */
  repeatedAfter: string[];
  /** What could not be looked at, even then. */
  failed: string[];
};

/** The name of a page as the name of a file. */
export const nameOf = (target: string): string => (target === "/" ? "home" : target.replace(/^\//, "").replaceAll(/[^a-zA-Z0-9]+/g, "-"));

/** Looks at every stop. One that can't be reached is tried once more. */
export async function takeTour({ folder, log, signal, visit }: Web, stops: readonly Stop[]): Promise<Tour> {
  const target = path.join(folder, PAGES_FOLDER);
  await mkdir(target, { recursive: true });
  const tour: Tour = { stops: stops.length, pictures: 0, overflow: [], violations: [], repeatedAfter: [], failed: [] };
  const look = async ({ name, path: address, act, isWindow = false, ...options }: Stop) => {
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
    }, { visitor: { locale: "en-US", timezoneId: "UTC" }, ...options });
    return { overflow, pictures, violations: [...violations].map(([violation, views]) => `${violation}, on ${views.join(" ")}`) };
  };
  await Promise.all(stops.map(async (stop) => {
    const explain = (error: unknown) => {
      signal.throwIfAborted();
      return `${stop.name}: ${error instanceof Error ? error.message : String(error)}`;
    };
    try {
      const seen = await look(stop).catch((error: unknown) => {
        const reason = explain(error);
        log.warn({ reason }, "a page could not be looked at and is opened once more");
        tour.repeatedAfter.push(reason);
        return look(stop);
      });
      tour.pictures += seen.pictures;
      tour.overflow.push(...seen.overflow);
      tour.violations.push(...seen.violations);
    } catch (error) {
      tour.failed.push(explain(error));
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
    ...PAGES, ...guides.map(({ slug }) => `/docs/${slug}`), "/explore?q=nothing-has-this-name", `/claim?address=${account}`, "/claim?address=0x12",
  ];
  const stops: Stop[] = [
    ...addresses.map((address) => ({ name: nameOf(address.replace(account, "with-payouts")), path: address })),
    { name: "distributor", path: `/d/${distributor}` },
    { name: "epoch", path: `/d/${distributor}/epochs/${id}` },
    { name: "manage-one", path: `/manage/${distributor}` },
    { name: "not-found", path: "/nothing-is-here", status: 404 },
    // Where no autopilot runs, there is no report, and the page says so.
    ...(config.appEnv === "production" ? [] : [{ name: "launch", path: "/launch", expected: /^503 \/v1\/launch$/ }]),
    { name: "wallet-none", path: "/claim", isWindow: true, act: async (page) => {
      await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
      await page.getByRole("dialog").getByText("No wallet found.").waitFor();
    } },
  ];
  return lab === null ? stops : [...stops, ...(await planStates(world, lab))];
}

/** What only shows after somebody has done something, or while something is going on. */
async function planStates(world: Web, lab: Lab): Promise<Stop[]> {
  const [{ wallet: visitor }, { ends, review, missed, busy }, { distributor, id }] = await Promise.all([lab.nextVisitor(), world.examples(), world.sample()]);
  const epoch = `/d/${distributor}/epochs/${id}`;
  const damage: Stop["intercept"] = { address: `${world.api.url}/v1/ledgers/*`, answer: async (route) => {
    const response = await passOn(route);
    await sendLedger(route, changeOneByte(new Uint8Array(await response.body())));
  } };
  const recomputeAll = async (page: Page) => {
    await recompute(page);
    await page.getByText("Everything that was compared").click();
  };
  /** Connects a wallet and waits for what the page tells it. */
  const connectFor = (text: string) => async (page: Page) => {
    await connect(page);
    await page.getByRole("main").getByText(text, { exact: true }).first().waitFor();
  };
  const manage = (name: string, act: Stop["act"], isWindow = false): Stop =>
    ({ name, path: `/manage/${busy.address}`, wallet: walletOf(lab, busy.issuer), act, isWindow });
  return [
    { name: "claim-connected", path: "/claim", wallet: walletOf(lab, visitor), act: connectFor("Ready to claim") },
    { name: "claim-upcoming", path: claimLink(review.recipient) },
    { name: "claim-expired", path: claimLink(missed.late) },
    { name: "claim-nothing", path: claimLink(newAddress()) },
    { name: "claim-without-api", path: "/claim", wallet: walletOf(lab, visitor), ...between(world, { is: "gone" }), act: async (page) => {
      await connect(page);
      await page.getByRole("main").getByRole("button", { name: "Try again" }).waitFor();
    } },
    { name: "wallet-connected", path: "/claim", wallet: walletOf(lab, visitor), isWindow: true, act: async (page) => {
      await connect(page);
      await page.getByRole("banner").getByRole("button", { name: /^Your wallet/ }).click();
      await page.getByRole("dialog", { name: "Your wallet" }).waitFor();
    } },
    { name: "distributor-of-others", path: `/d/${ends.address}` },
    { name: "distributor-busy", path: `/d/${busy.address}` },
    { name: "epoch-review", path: `/d/${review.address}/epochs/1` },
    ...["closed", "ended", "cancelled"].map((name, index) => ({ name: `epoch-${name}`, path: `/d/${ends.address}/epochs/${index + 1}` })),
    { name: "epoch-match", path: epoch, act: recomputeAll },
    { name: "epoch-no-match", path: epoch, intercept: damage, act: recomputeAll },
    { name: "verify-file", path: "/verify", act: async (page) => {
      await chooseFile(page, "Ledger file (optional)", "epoch-1.ledger", ends.ledger);
      await recomputeAll(page);
    } },
    ...planWizard(lab),
    { name: "manage-connected", path: "/manage", wallet: walletOf(lab, busy.issuer), act: async (page) => {
      await connect(page);
      await page.getByRole("table", { name: "Your distributors" }).waitFor();
    } },
    { ...manage("manage-stranger", connectFor("This wallet doesn't own this distributor.")), wallet: walletOf(lab, visitor) },
    manage("manage-owner", openManage),
    manage("manage-forms", async (page) => {
      await openManage(page);
      await sectionOf(page, "Rules").getByRole("button", { name: "Schedule new rules" }).click();
      await sectionOf(page, "Profile").getByRole("button", { name: "Edit profile" }).click();
      await sectionOf(page, "Advanced").locator("summary").click();
    }),
    manage("manage-stop", async (page) => {
      await openManage(page);
      await sectionOf(page, "Latest epoch").getByRole("button", { name: "Stop this epoch" }).click();
      await page.getByRole("dialog", { name: "Stop epoch 1?" }).waitFor();
    }, true),
  ];
}

/** Until everything that is scheduled is there: the new rules, and the new operators. */
async function openManage(page: Page): Promise<void> {
  await connect(page);
  await sectionOf(page, "Latest epoch").getByRole("button", { name: "Stop this epoch" }).waitFor();
  await expect(page.getByRole("table")).toHaveCount(2);
}

/** Every step of the wizard, with entries and with mistakes, and the page after it. */
function planWizard(lab: Lab): Stop[] {
  const [reader, buyer] = [walletOf(lab, lab.nextIssuer()), walletOf(lab, lab.nextIssuer())];
  const enter = (last: number) => async (page: Page) => {
    await answerTo(page, QUESTIONS.asset, "ETH").check();
    await goOn(page, 1);
    await answerTo(page, QUESTIONS.recipients, "Token holders").check();
    const { token } = await lab.holding();
    await fieldOf(page, "Token address").fill(getAddress(token));
    await fieldOf(page, "More addresses to exclude").fill(`${getAddress(newAddress())}\n${getAddress(newAddress())}`);
    if (last > 1) await goOn(page, 2);
    if (last > 2) await goOn(page, 3);
    if (last < 3) return;
    await answerTo(page, QUESTIONS.splitter, "Yes, share a fixed percentage").check();
    await fieldOf(page, "Share for recipients").fill("12.5");
    await fieldOf(page, "Beneficiary of the rest").fill(getAddress(newAddress()));
    if (last < 4) return;
    await goOn(page, 4);
    await connect(page);
    for (const promise of PROMISES) await page.getByRole("checkbox", { name: promise }).check();
  };
  const refuse = (page: Page) => page.getByRole("button", { name: "Continue" }).click();
  return [
    { name: "create-asset-mistake", path: "/create", act: refuse },
    { name: "create-recipients-holders", path: "/create", act: enter(1) },
    { name: "create-recipients-list", path: "/create", act: async (page) => {
      await answerTo(page, QUESTIONS.asset, "ETH").check();
      await goOn(page, 1);
      await answerTo(page, QUESTIONS.recipients, "Fixed list").check();
      await fieldOf(page, "Recipients and shares").fill(Array.from({ length: 7 }, (_, i) => `${getAddress(newAddress())}, ${i + 1}`).join("\n"));
    } },
    { name: "create-recipients-mistakes", path: "/create", act: async (page) => {
      await answerTo(page, QUESTIONS.asset, "ETH").check();
      await goOn(page, 1);
      await answerTo(page, QUESTIONS.recipients, "Fixed list").check();
      await fieldOf(page, "Recipients and shares").fill(`${newAddress()}\n0x12, 4\n${newAddress()}, 1.5`);
      await refuse(page);
    } },
    { name: "create-schedule", path: "/create", act: enter(2) },
    { name: "create-splitter", path: "/create", act: enter(3) },
    { name: "create-review", path: "/create", wallet: reader, act: enter(4) },
    { name: "create-done", path: "/create", wallet: buyer, expected: NOT_READ_YET, act: async (page) => {
      await enter(4)(page);
      await create(page, lab, buyer, NOWHERE);
    } },
  ];
}

const repetitionsOf = ({ repeatedAfter }: Tour) => (repeatedAfter.length === 0 ? {} : { repeatedAfter });

/** W15 */
export async function breakNoRule(web: Web, { evidence }: Notes): Promise<void> {
  const tour = await web.tour();
  mustEqual("the pages that could not be opened", tour.failed, []);
  mustEqual("the rules of accessibility that a page breaks", tour.violations, []);
  evidence({ pages: tour.stops, widths: CHECKED_WIDTHS, themes: THEMES, ...repetitionsOf(tour) });
}

/** W16 */
export async function fitEveryScreen(web: Web, { evidence }: Notes): Promise<void> {
  const tour = await web.tour();
  mustEqual("the pages that could not be opened", tour.failed, []);
  mustEqual("the pages that scroll sideways", tour.overflow, []);
  evidence({ pages: tour.stops, pictures: tour.pictures, folder: path.join(web.folder, PAGES_FOLDER), ...repetitionsOf(tour) });
}

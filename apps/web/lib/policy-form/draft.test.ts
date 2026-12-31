import { afterEach, describe, expect, test, vi } from "vitest";
import type * as DraftModule from "./draft.ts";
import { NO_DRAFT, parseDraft } from "./draft.ts";

/** The storage of one tab, which outlives a reload of the page. */
function tab(first: Record<string, string> = {}) {
  const items = new Map(Object.entries(first));
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
  vi.stubGlobal("sessionStorage", storage);
  return items;
}

/** The page after a reload: the module starts from nothing. */
async function reload(): Promise<typeof DraftModule> {
  vi.resetModules();
  return await import("./draft.ts");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what was typed", () => {
  test("is still there after a reload, under the name that the privacy page gives", async () => {
    const items = tab();
    (await reload()).changeDraft((draft) => ({ ...draft, step: 2, entries: { ...draft.entries, sharePercent: "12.5" } }));
    expect([...items.keys()]).toEqual(["azara_create"]);
    let after = NO_DRAFT;
    (await reload()).changeDraft((draft) => (after = draft));
    expect(after).toMatchObject({ step: 2, entries: { sharePercent: "12.5" } });
  });

  test("lasts as long as the page when the browser stores nothing", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } });
    const { changeDraft } = await reload();
    changeDraft((draft) => ({ ...draft, step: 1 }));
    changeDraft((draft) => {
      expect(draft.step).toBe(1);
      return draft;
    });
  });
});

test("somebody who has created a distributor with an older version of the page still finds it", () => {
  const [distributor, asset, owner] = [`0x${"d1".repeat(20)}`, `0x${"00".repeat(20)}`, `0x${"0a".repeat(20)}`];
  const older = { distributor, asset, owner, splitter: null, isCreated: true };
  expect(parseDraft(JSON.stringify({ ...NO_DRAFT, sent: older })).sent).toEqual({ ...older, hash: null });
  const hash = `0x${"ab".repeat(32)}`;
  expect(parseDraft(JSON.stringify({ ...NO_DRAFT, sent: { ...older, hash } })).sent).toEqual({ ...older, hash });
});

test.each([
  ["nothing", null], ["not JSON", "{"], ["another shape", '{"step":1}'], ["a step that doesn't exist", JSON.stringify({ ...NO_DRAFT, step: 9 })],
  ["an address that isn't one", JSON.stringify({ ...NO_DRAFT, sent: { distributor: "0x12" } })],
])("%s in the storage starts a new draft", (_name, text) => {
  expect(parseDraft(text)).toEqual(NO_DRAFT);
});

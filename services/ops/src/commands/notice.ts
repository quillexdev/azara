// Shows a text on every page of the website, for example during an incident, and takes it away
// again: `notice <text>` and `notice --clear`. See docs/14 section 2.
import { deleteSetting, writeSetting } from "@azara/db";
import { noticeSchema } from "@azara/protocol/api";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "notice",
  variables: {},
  run: async ({ args, database: { db } }) => {
    const text = args.join(" ").trim();
    if (text === "") throw new Error("say what to show, or --clear");
    if (text === "--clear") {
      await deleteSetting(db, "notice");
      return { passed: true, summary: { notice: null } };
    }
    if (text.startsWith("--")) throw new Error(`${text} is no option, the only one is --clear`);
    const notice = noticeSchema.parse({ text, since: Math.floor(Date.now() / 1_000) });
    await writeSetting(db, "notice", notice);
    return { passed: true, summary: { notice } };
  },
});

// Tells the autopilot to try a step of the launch again that needed attention, for example
// `retry-step T6`. That is for causes outside of the code, such as an RPC that was down. A new
// release starts such a step again by itself.
import { setBack } from "../autopilot/steps.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "retry-step",
  variables: {},
  run: async ({ args: [id = ""], database }) => {
    if (!(await setBack(database.db, id))) throw new Error(`there is no step "${id}" that needs attention`);
    return { passed: true, summary: { step: id } };
  },
});

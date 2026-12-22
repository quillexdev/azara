// The autopilot is a service, so it never returns. See src/autopilot.
import { startAutopilot } from "../autopilot/index.ts";
import type { Command } from "../command.ts";

const autopilot: Command = () => startAutopilot();

export default autopilot;

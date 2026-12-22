// The few things that `ops` does through Railway's API, with a project token that is only
// good for the environment it runs in.
import { z } from "zod";

export const RAILWAY_API = "https://backboard.railway.com/graphql/v2";
const TIMEOUT_MS = 30_000;

const answer = z.object({ data: z.unknown(), errors: z.array(z.object({ message: z.string() })).optional() });
const scope = z.object({ projectToken: z.object({ environmentId: z.string() }) });
const instances = z.object({
  environment: z.object({
    serviceInstances: z.object({
      edges: z.array(
        z.object({
          node: z.object({ serviceName: z.string(), latestDeployment: z.object({ id: z.string(), status: z.string() }).nullable() }),
        }),
      ),
    }),
  }),
});

export type RailwayService = {
  name: string;
  /** Null when it was never deployed. */
  deploymentId: string | null;
};

export class Railway {
  readonly #token: string;
  readonly #api: string;

  constructor(token: string, api: string = RAILWAY_API) {
    this.#token = token;
    this.#api = api;
  }

  async #ask(query: string, variables: Record<string, string> = {}): Promise<unknown> {
    const response = await fetch(this.#api, {
      body: JSON.stringify({ query, variables }),
      headers: { "content-type": "application/json", "project-access-token": this.#token },
      method: "POST",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Railway answered with status ${response.status}`);
    const { data, errors } = answer.parse(await response.json());
    if (errors !== undefined && errors.length > 0) throw new Error(`Railway refused: ${errors.map(({ message }) => message).join(". ")}`);
    return data;
  }

  /** The services of the environment that the token belongs to. */
  async services(): Promise<RailwayService[]> {
    const { projectToken } = scope.parse(await this.#ask("query { projectToken { environmentId } }"));
    const { environment } = instances.parse(
      await this.#ask(
        `query ($id: String!) {
          environment(id: $id) { serviceInstances { edges { node { serviceName latestDeployment { id status } } } } }
        }`,
        { id: projectToken.environmentId },
      ),
    );
    return environment.serviceInstances.edges.map(({ node }) => ({
      name: node.serviceName,
      deploymentId: node.latestDeployment?.id ?? null,
    }));
  }

  /** Starts the same image again, without building anything. */
  async restart(deploymentId: string): Promise<void> {
    await this.#ask("mutation ($id: String!) { deploymentRestart(id: $id) }", { id: deploymentId });
  }
}

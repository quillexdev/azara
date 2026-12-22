import { z } from "zod";

/** Reads and checks variables. The error names every variable that is wrong, but never a value. */
export function readEnv<Shape extends z.ZodRawShape>(
  shape: Shape,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<z.ZodObject<Shape>> {
  const parsed = z.object(shape).safeParse(source);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(({ path: [name], message }) => {
    const isMissing = source[String(name)] === undefined;
    return `${String(name)} ${isMissing ? "is missing" : `is not valid: ${message}`}`;
  });
  throw new Error(`Check the variables of this service. ${problems.join(". ")}`);
}

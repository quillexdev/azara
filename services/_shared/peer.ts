// Staging and production tell each other how the launch is going. Both know the same
// secret, and a request carries proof of it that works for one minute. See docs/07 section 3.
import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-azara-signature";
const VALID_SECONDS = 60;

type Request = { method: string; path: string };

function codeOf(secret: string, { method, path }: Request, time: number): Buffer {
  return createHmac("sha256", secret).update(`${method.toUpperCase()}\n${path}\n${time}`).digest();
}

/** The value for the header, for example `1767225600.5f3c…`. */
export function signRequest(secret: string, request: Request, now = Math.floor(Date.now() / 1_000)): string {
  return `${now}.${codeOf(secret, request, now).toString("hex")}`;
}

export function isSignedRequest(
  secret: string,
  request: Request,
  signature: string | undefined,
  now = Math.floor(Date.now() / 1_000),
): boolean {
  const [, time = "", code = ""] = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(signature ?? "") ?? [];
  if (code === "" || Math.abs(now - Number(time)) > VALID_SECONDS) return false;
  return timingSafeEqual(Buffer.from(code, "hex"), codeOf(secret, request, Number(time)));
}

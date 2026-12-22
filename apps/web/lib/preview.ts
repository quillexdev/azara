// The cookie that opens the closed production site for the test suite, see docs/12 section 7.
// This file uses nothing but node:crypto, so the operations tool imports it as it is.
//
//   name    azara_preview
//   value   <expiry in Unix seconds>.<HMAC-SHA256 of "azara-preview:<expiry>" as 64 hex digits>
//   key     the text of SITE_PREVIEW_SECRET, at least 32 characters
//
// A cookie works until its expiry, and never longer than one hour after it was made. With
// Playwright:
//
//   const value = signPreview(secret);
//   await context.addCookies([{ name: PREVIEW_COOKIE, value, url: siteUrl, httpOnly: true }]);
import { createHmac, timingSafeEqual } from "node:crypto";

export const PREVIEW_COOKIE = "azara_preview";
const VALID_SECONDS = 3_600;
const MIN_SECRET_LENGTH = 32;

function codeOf(secret: string, expiry: number): Buffer {
  return createHmac("sha256", secret).update(`azara-preview:${expiry}`).digest();
}

function nowInSeconds(): number {
  return Math.floor(Date.now() / 1_000);
}

export function signPreview(secret: string, now = nowInSeconds()): string {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error("SITE_PREVIEW_SECRET must have at least 32 characters");
  const expiry = now + VALID_SECONDS;
  return `${expiry}.${codeOf(secret, expiry).toString("hex")}`;
}

/** Without a proper secret no cookie is good enough, so a missing variable keeps the site closed. */
export function isPreview(secret: string | undefined, cookie: string | undefined, now = nowInSeconds()): boolean {
  if (secret === undefined || secret.length < MIN_SECRET_LENGTH) return false;
  const [, expiry = "", code = ""] = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(cookie ?? "") ?? [];
  if (code === "" || Number(expiry) <= now || Number(expiry) > now + VALID_SECONDS) return false;
  return timingSafeEqual(Buffer.from(code, "hex"), codeOf(secret, Number(expiry)));
}

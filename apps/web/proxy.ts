// Runs before every page: the headers of docs/08 section 15, and the closed production site.
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createPublicClient, http } from "viem";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { CLOSED_HEADER, createGate, OPENING_PATH, opensWhileClosed } from "@/lib/gate.ts";
import { isPreview, PREVIEW_COOKIE } from "@/lib/preview.ts";

const GATE_TIMEOUT_MS = 2_000;

const isSiteClosed = createGate({ load: () => api.config({ signal: AbortSignal.timeout(GATE_TIMEOUT_MS) }), guess: lacksContracts });

/** Production opens after its contracts exist, so without them it is closed, whatever the API would say. */
async function lacksContracts(): Promise<boolean> {
  if (settings.env !== "production") return false;
  const client = createPublicClient({ transport: http(settings.rpcUrl, { retryCount: 0, timeout: GATE_TIMEOUT_MS }) });
  return (await client.getCode({ address: settings.factory })) === undefined;
}

/** Next finds the nonce in this header and puts it on every script and style it writes. */
function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data:", // wallets announce their icons as data: addresses
    "font-src 'self'",
    `connect-src 'self' ${new URL(settings.apiUrl).origin} ${new URL(settings.rpcUrl).origin}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const policy = contentSecurityPolicy(randomBytes(16).toString("base64"));
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", policy);
  headers.delete(CLOSED_HEADER); // only this function may set it

  const response = await answer(request, headers);
  response.headers.set("content-security-policy", policy);
  response.headers.set("cross-origin-opener-policy", "same-origin-allow-popups");
  response.headers.set("referrer-policy", "same-origin");
  response.headers.set("strict-transport-security", "max-age=63072000");
  response.headers.set("x-content-type-options", "nosniff");
  if (settings.env !== "production") response.headers.set("x-robots-tag", "noindex");
  return response;
}

async function answer(request: NextRequest, headers: Headers): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  const home = new URL("/", request.url);
  const mayPreview = isPreview(process.env.SITE_PREVIEW_SECRET, request.cookies.get(PREVIEW_COOKIE)?.value);
  if (mayPreview || !(await isSiteClosed())) {
    return pathname === OPENING_PATH ? NextResponse.redirect(home) : NextResponse.next({ request: { headers } });
  }
  headers.set(CLOSED_HEADER, "1");
  if (pathname === "/") return NextResponse.rewrite(new URL(OPENING_PATH, request.url), { request: { headers } });
  return opensWhileClosed(pathname) ? NextResponse.next({ request: { headers } }) : NextResponse.redirect(home);
}

export const config = {
  // Files don't need any of this: what Next built, the image for social networks, and what lies in
  // public/ and app/ as a file.
  matcher: ["/((?!_next/|opengraph-image|.*\\.(?:ico|png|svg|txt|webmanifest|xml)$).*)"],
};

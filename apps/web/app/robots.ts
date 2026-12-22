import type { MetadataRoute } from "next";
import { settings } from "@/lib/config.ts";

/**
 * Rehearsal and staging don't want to be found either. They say so in a header on every page,
 * see proxy.ts, and a crawler has to be let in to read it.
 */
export default function robots(): MetadataRoute.Robots {
  const rules = { userAgent: "*", allow: "/" };
  return settings.env === "production" ? { rules, sitemap: `${settings.siteUrl}/sitemap.xml` } : { rules };
}

import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Azara",
    short_name: "Azara",
    description: "Revenue payouts anyone can recompute, on Robinhood Chain.",
    start_url: "/",
    // A wallet lives in the browser or around it, so the site stays there too.
    display: "browser",
    background_color: "#f2f6f3",
    theme_color: "#f2f6f3",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

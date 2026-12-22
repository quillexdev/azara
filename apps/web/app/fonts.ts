import { Schibsted_Grotesk, Spline_Sans_Mono } from "next/font/google";

// Next downloads both families during the build and serves them from this site, so a visitor's
// browser never talks to a font service.
export const grotesk = Schibsted_Grotesk({ subsets: ["latin"], variable: "--font-grotesk" });

/** Only for addresses, hashes and block numbers. */
export const spline = Spline_Sans_Mono({ subsets: ["latin"], variable: "--font-spline", preload: false });

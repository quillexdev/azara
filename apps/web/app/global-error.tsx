"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button.tsx";
import { grotesk } from "./fonts.ts";
import "./globals.css";

type Props = { error: Error & { digest?: string }; retry: () => void };

/** The last resort, when even the shell can't be rendered. It replaces the whole document. */
export default function GlobalError({ error, retry }: Props) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <html className={`${grotesk.variable} font-sans`} lang="en">
      <body>
        <title>Something went wrong · Azara</title>
        <main className="page-width grid justify-items-start gap-6 py-28">
          <h1 className="text-38">Something went wrong.</h1>
          {error.digest !== undefined && <p>Reference: {error.digest}</p>}
          <Button onClick={retry} variant="secondary">
            Try again
          </Button>
        </main>
      </body>
    </html>
  );
}

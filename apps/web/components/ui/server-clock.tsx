"use client";

import { useEffect } from "react";
import { setServerTime } from "@/lib/server-time.ts";

/** Every page on which somebody signs a message needs `<ServerClock at={serverTime()} />`. It shows nothing. */
export function ServerClock({ at }: { at: number }) {
  useEffect(() => {
    setServerTime(at);
  }, [at]);
  return null;
}

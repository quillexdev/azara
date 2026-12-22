"use client";

import { useState } from "react";
import { THEME_COOKIE } from "@/lib/theme.ts";
import type { Theme } from "@/lib/theme.ts";

const CHOICES: readonly { theme: Theme | null; label: string }[] = [
  { theme: null, label: "System" },
  { theme: "light", label: "Light" },
  { theme: "dark", label: "Dark" },
];
const YEAR = 31_536_000;

/** Changes the colours at once and keeps the choice for the next visit. See lib/theme.ts. */
export function ThemeChoice({ initial }: { initial: Theme | null }) {
  const [chosen, setChosen] = useState(initial);
  const choose = (theme: Theme | null) => {
    setChosen(theme);
    const { protocol } = window.location;
    const lasts = theme === null ? 0 : YEAR;
    document.cookie = `${THEME_COOKIE}=${theme ?? ""}; path=/; max-age=${lasts}; samesite=lax${protocol === "https:" ? "; secure" : ""}`;
    if (theme === null) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  };
  return (
    <fieldset>
      <legend className="mb-1 text-15 text-muted">Theme</legend>
      <div className="flex gap-6">
        {CHOICES.map(({ theme, label }) => (
          <label
            className="flex min-h-11 cursor-pointer items-center border-b-2 border-transparent text-15 has-checked:border-leaf has-checked:font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-leaf"
            key={label}
          >
            <input
              checked={chosen === theme}
              className="sr-only"
              name="theme"
              onChange={() => {
                choose(theme);
              }}
              type="radio"
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

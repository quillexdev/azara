"use client";

import { useState } from "react";
import { chooseTheme } from "@/lib/theme.ts";
import type { Theme } from "@/lib/theme.ts";

const CHOICES: readonly { theme: Theme | null; label: string }[] = [
  { theme: null, label: "System" },
  { theme: "light", label: "Light" },
  { theme: "dark", label: "Dark" },
];

export function ThemeChoice({ initial }: { initial: Theme | null }) {
  const [chosen, setChosen] = useState(initial);
  return (
    <fieldset>
      <legend className="mb-1 text-15 text-muted">Theme</legend>
      <div className="flex gap-6">
        {CHOICES.map(({ theme, label }) => (
          <label
            className="-mx-2 cursor-pointer px-2 text-15 has-focus-visible:outline-2 has-focus-visible:outline-leaf"
            key={label}
          >
            <input
              checked={chosen === theme}
              className="peer sr-only"
              name="theme"
              onChange={() => {
                setChosen(theme);
                chooseTheme(theme);
              }}
              type="radio"
            />
            <span className="flex min-h-11 items-center border-b-2 border-transparent peer-checked:border-leaf peer-checked:font-medium">
              {label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

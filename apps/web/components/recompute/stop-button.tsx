"use client";

import { Button } from "@/components/ui/button.tsx";

/** Goes away with the work that it stops, so it hands the focus to the button that starts it again. */
export function StopButton({ onStop }: { onStop: () => void }) {
  return (
    <Button
      onClick={({ currentTarget }) => {
        currentTarget.form?.querySelector<HTMLButtonElement>("button[type=submit]")?.focus();
        onStop();
      }}
      variant="quiet"
    >
      Stop
    </Button>
  );
}

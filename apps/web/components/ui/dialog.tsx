"use client";

import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { CrossIcon } from "./icons.tsx";

type Props = {
  isOpen: boolean;
  /** Called for the close button, the Escape key and a click beside the dialog. */
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** The buttons at the end. The one that goes ahead comes first. */
  actions?: ReactNode;
};

/** The browser's own modal dialog: it keeps the focus inside and gives it back when it closes. */
export function Dialog({ isOpen, onClose, title, children, actions }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null || dialog.open === isOpen) return;
    if (isOpen) dialog.showModal();
    else dialog.close();
  }, [isOpen]);

  return (
    <dialog
      aria-labelledby={titleId}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-dialog overflow-y-auto rounded-panel border border-line bg-surface text-ink shadow-float backdrop:bg-[rgb(12_23_18/0.55)]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onClose={onClose}
      ref={ref}
    >
      {isOpen && (
        <div className="grid gap-4 p-6">
          <div className="flex items-start justify-between gap-4">
            <h2 className="text-21" id={titleId}>
              {title}
            </h2>
            <button
              aria-label="Close"
              className="-mt-2.5 -mr-3 flex size-11 shrink-0 items-center justify-center rounded-control text-muted hover:text-ink"
              onClick={onClose}
              type="button"
            >
              <CrossIcon />
            </button>
          </div>
          {children}
          {actions !== undefined && <div className="mt-2 flex flex-wrap gap-3">{actions}</div>}
        </div>
      )}
    </dialog>
  );
}

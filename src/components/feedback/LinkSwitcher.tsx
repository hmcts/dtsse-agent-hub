"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useDismiss } from "@/components/assistant/useDismiss";
import { Icon } from "./shellLook";

export interface LinkChoice {
  label: string;
  href: string;
}

/**
 * The link's label in the review bar's title. With other live links in the project it becomes a menu of them, each
 * opening its own review page in a new tab; with none it is the plain label.
 */
export function LinkSwitcher({ label, others }: Readonly<{ label: string; others: LinkChoice[] }>) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    if (ref.current?.contains(document.activeElement)) {
      trigger.current?.focus();
    }
    setOpen(false);
  }, []);

  useDismiss(open, ref, close);

  useEffect(() => {
    if (open) {
      menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }
  }, [open]);

  if (others.length === 0) {
    return <span className="min-w-0 truncate text-asst-muted">{label}</span>;
  }
  return (
    <span ref={ref} className="relative flex min-w-0">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        className="flex min-w-0 items-center gap-1 rounded-md text-asst-muted hover:text-asst-text"
      >
        <span className="min-w-0 truncate">{label}</span>
        <Icon name="chevronDown" className="size-3.5" />
      </button>
      {open ? (
        <div
          ref={menu}
          role="menu"
          aria-label="Other links"
          className="absolute left-0 top-[calc(100%+6px)] z-30 flex w-60 flex-col gap-0.5 rounded-xl border border-asst-strong bg-asst-hover p-1.5 text-asst-text shadow-2xl"
        >
          {others.map((other) => (
            <a
              key={other.href}
              href={other.href}
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="truncate rounded-lg px-2.5 py-2 text-left text-sm hover:bg-asst-active"
            >
              {other.label}
            </a>
          ))}
        </div>
      ) : null}
    </span>
  );
}

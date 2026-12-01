"use client";

import { useMenuButton } from "@/components/assistant/useMenuButton";
import { Icon } from "./shellLook";

export interface LinkChoice {
  label: string;
  href: string;
}

/**
 * The arrow after the link's label in the review bar's title: a menu of the project's other live links, each opening
 * its own review page in a new tab. With no other links there is nothing to switch to, so it renders nothing.
 */
export function LinkSwitcher({ others }: Readonly<{ others: LinkChoice[] }>) {
  const menu = useMenuButton();
  if (others.length === 0) {
    return null;
  }
  return (
    <span ref={menu.container} className="relative flex shrink-0">
      <button
        ref={menu.trigger}
        type="button"
        aria-label="Other links"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={menu.toggle}
        onKeyDown={menu.onTriggerKeyDown}
        className="flex items-center rounded-md text-asst-muted hover:text-asst-text"
      >
        <Icon name="chevronDown" className="size-3.5" />
      </button>
      {menu.open ? (
        <div
          ref={menu.menu}
          role="menu"
          aria-label="Other links"
          onKeyDown={menu.onMenuKeyDown}
          className="absolute left-0 top-[calc(100%+6px)] z-30 flex w-60 flex-col gap-0.5 rounded-xl border border-asst-strong bg-asst-hover p-1.5 text-asst-text shadow-2xl"
        >
          {others.map((other) => (
            <a
              key={other.href}
              href={other.href}
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              tabIndex={-1}
              onClick={menu.close}
              className="truncate rounded-lg px-2.5 py-2 text-left text-sm hover:bg-asst-active focus:bg-asst-active focus:outline-hidden"
            >
              {other.label}
            </a>
          ))}
        </div>
      ) : null}
    </span>
  );
}

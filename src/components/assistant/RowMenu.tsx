"use client";

import { type ReactNode, type RefObject, useCallback, useRef, useState } from "react";
import { panelPlacement, UNREACHABLE } from "@/components/assistant/ChatMenu";
import { useDismiss } from "@/components/assistant/useDismiss";
import { actionThrew } from "@/web/action-fault";

/** A menu item's look, for the buttons a sidebar row's menu lists. */
export const ROW_MENU_ITEM = "rounded-lg px-2.5 py-2 text-left text-sm hover:bg-asst-active";

export interface RowMenuState<View extends string> {
  open: "closed" | View;
  problem: string | null;
  placed: { above: boolean; width: number };
  ref: RefObject<HTMLDivElement | null>;
  trigger: RefObject<HTMLButtonElement | null>;
  close: () => void;
  show: (next: View) => void;
  toggle: () => void;
  fail: (problem: string) => void;
  /** Runs `work`, closing the menu once it is done or saying why it was not. */
  run: (what: string, work: () => Promise<void>) => Promise<void>;
}

/**
 * The state of a sidebar row's `⋯` menu: which of its views is open, where it is placed, and what went wrong. Closing it
 * hands focus back to the trigger when focus was inside, and a click or Escape outside closes it.
 */
export function useRowMenu<View extends string>(first: View, onOpen?: () => void): RowMenuState<View> {
  const [open, setOpen] = useState<"closed" | View>("closed");
  const [problem, setProblem] = useState<string | null>(null);
  const [placed, setPlaced] = useState({ above: false, width: 240 });
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    if (ref.current?.contains(document.activeElement)) {
      trigger.current?.focus();
    }
    setOpen("closed");
  }, []);

  useDismiss(open !== "closed", ref, close);

  function show(next: View): void {
    setProblem(null);
    setOpen(next);
  }

  function toggle(): void {
    if (open !== "closed") {
      close();
      return;
    }
    setPlaced(panelPlacement(trigger.current));
    onOpen?.();
    show(first);
  }

  async function run(what: string, work: () => Promise<void>): Promise<void> {
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(actionThrew(error, UNREACHABLE(what)));
      return;
    }
    close();
  }

  return { open, problem, placed, ref, trigger, close, show, toggle, fail: setProblem, run };
}

/** The `⋯` trigger and, while it is open, the panel holding `children` above what went wrong. `after` sits outside it. */
export function RowMenuFrame<View extends string>({
  menu,
  label,
  triggerClassName,
  children,
  after
}: Readonly<{ menu: RowMenuState<View>; label: string; triggerClassName: string; children: ReactNode; after?: ReactNode }>) {
  return (
    <div ref={menu.ref} className="relative shrink-0">
      <button
        ref={menu.trigger}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu.open !== "closed"}
        onClick={menu.toggle}
        className={triggerClassName}
      >
        ⋯
      </button>
      {menu.open === "closed" ? null : (
        <div
          style={{ width: menu.placed.width }}
          className={`absolute right-0 z-30 flex flex-col gap-0.5 rounded-xl border border-asst-strong bg-asst-hover p-1.5 shadow-2xl ${
            menu.placed.above ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]"
          }`}
        >
          {children}
          {menu.problem === null ? null : (
            <p role="alert" className="px-1.5 pb-1 text-xs text-asst-error">
              {menu.problem}
            </p>
          )}
        </div>
      )}
      {after}
    </div>
  );
}

/** What a copy put on the clipboard, said once it is there. */
export function RowMenuCopied({ children }: Readonly<{ children: ReactNode }>) {
  return <output className="block p-1 text-sm">{children}</output>;
}

/** Asks before archiving: `question` says what archiving does, and Archive runs `onArchive`. */
export function RowMenuArchive<View extends string>({
  menu,
  question,
  onArchive
}: Readonly<{ menu: RowMenuState<View>; question: string; onArchive: () => Promise<void> }>) {
  return (
    <div className="flex flex-col gap-2 p-1">
      <p className="text-sm">{question}</p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={menu.close} className="rounded-lg border border-asst-strong px-3 py-1.5 text-sm">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void menu.run("archive", onArchive)}
          className="rounded-lg bg-asst-error px-3 py-1.5 text-sm font-semibold text-asst-ink"
        >
          Archive
        </button>
      </div>
    </div>
  );
}

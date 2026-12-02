"use client";

import { useCallback, useRef, useState } from "react";
import { panelPlacement, UNREACHABLE } from "@/components/assistant/ChatMenu";
import { useDismiss } from "@/components/assistant/useDismiss";
import { verificationPath } from "@/components/visual-regression/look";
import { ARCHIVED_VERIFICATION_DAYS } from "@/visual-regression/limits";
import { actionThrew } from "@/web/action-fault";

const NOT_COPIED = "the link could not be copied; open the verification to copy it from the address bar";

/**
 * A visual regression verification's options in the sidebar, in the shape of `FeedbackMenu`: pin it for the viewer
 * alone, copy its address for someone on its team, or archive it, which is offered only to its owner (`archivable`).
 */
export function VerificationMenu({
  title,
  pinned,
  archivable,
  verificationId,
  onPin,
  onArchive,
  onOpen,
  triggerClassName
}: Readonly<{
  title: string;
  pinned: boolean;
  archivable: boolean;
  verificationId: string;
  onPin: (pinned: boolean) => Promise<void>;
  onArchive: () => Promise<void>;
  onOpen?: () => void;
  triggerClassName: string;
}>) {
  const [open, setOpen] = useState<"closed" | "menu" | "archive" | "copied">("closed");
  const [problem, setProblem] = useState<string | null>(null);
  const [placed, setPlaced] = useState({ above: false, width: 240 });
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `Options for ${title}`;

  const close = useCallback(() => {
    if (ref.current?.contains(document.activeElement)) {
      trigger.current?.focus();
    }
    setOpen("closed");
  }, []);

  useDismiss(open !== "closed", ref, close);

  function show(next: "menu" | "archive" | "copied"): void {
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
    show("menu");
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

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${verificationPath(verificationId)}`);
      show("copied");
    } catch {
      setProblem(NOT_COPIED);
    }
  }

  const item = "rounded-lg px-2.5 py-2 text-left text-sm hover:bg-asst-active";
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open !== "closed"}
        onClick={toggle}
        className={triggerClassName}
      >
        ⋯
      </button>
      {open === "closed" ? null : (
        <div
          style={{ width: placed.width }}
          className={`absolute right-0 z-30 flex flex-col gap-0.5 rounded-xl border border-asst-strong bg-asst-hover p-1.5 shadow-2xl ${
            placed.above ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]"
          }`}
        >
          {open === "menu" ? (
            <div role="menu" aria-label={label} className="flex flex-col gap-0.5">
              <button type="button" role="menuitem" className={item} onClick={() => void run(pinned ? "unpin" : "pin", () => onPin(!pinned))}>
                {pinned ? "Unpin" : "Pin"}
              </button>
              <button type="button" role="menuitem" className={item} onClick={() => void copy()}>
                Copy link
              </button>
              {archivable ? (
                <button type="button" role="menuitem" className={`${item} text-asst-error`} onClick={() => show("archive")}>
                  Archive verification
                </button>
              ) : null}
            </div>
          ) : open === "copied" ? (
            <p role="status" className="p-1 text-sm">
              Link copied. Only the verification's team can open it.
            </p>
          ) : (
            <div className="flex flex-col gap-2 p-1">
              <p className="text-sm">{`Archive this verification? It leaves every list now, and is deleted after ${ARCHIVED_VERIFICATION_DAYS} days.`}</p>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={close} className="rounded-lg border border-asst-strong px-3 py-1.5 text-sm">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void run("archive", onArchive)}
                  className="rounded-lg bg-asst-error px-3 py-1.5 text-sm font-semibold text-asst-ink"
                >
                  Archive
                </button>
              </div>
            </div>
          )}
          {problem === null ? null : (
            <p role="alert" className="px-1.5 pb-1 text-xs text-asst-error">
              {problem}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

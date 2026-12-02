"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { briefingRequest } from "@/assistant/briefing";
import { useDismiss } from "@/components/assistant/useDismiss";
import { TOOL_SUBTITLE, TOOL_TITLE, VISUAL_REGRESSION_PATH } from "@/components/visual-regression/look";
import type { ActionResult } from "@/web/action";
import { actionThrew } from "@/web/action-fault";

/** `startConversation`: a new chat and its first message, which is how the morning briefing is run. */
export type StartChatAction = (input: { product: unknown; body: unknown; title?: unknown }) => Promise<ActionResult<{ id: string }>>;

/** One workflow the menu offers: its own page, so a link. */
type Workflow = { href: string; label: string; hint: string };

const WELSH: Workflow = { href: "/assistant/welsh", label: "Welsh translations", hint: "Search, scan, send and apply a service's Welsh" };
const BULK_SCAN: Workflow = { href: "/assistant/bulk-scan", label: "Bulk Scan forms", hint: "Build a form's capture sheet, transformation sheet and code" };
const NEW_FEEDBACK: Workflow = { href: "/assistant/feedback/new", label: "New feedback project", hint: "Share a prototype for comments and recorded feedback" };
const VISUAL_REGRESSION: Workflow = { href: VISUAL_REGRESSION_PATH, label: TOOL_TITLE, hint: TOOL_SUBTITLE };

/** Where the viewer's Mentions list is, which is also the `activeId` its page passes, so the sidebar marks it open. */
export const MENTIONS_PATH = "/assistant/feedback/mentions";
const MENTIONS: Workflow = { href: MENTIONS_PATH, label: "Mentions", hint: "Feedback comments that named you, old and new" };

/**
 * The sidebar's plus: the workflows a person can open beside their chats. Morning briefing is offered only to someone
 * who has connected Microsoft 365, which most of it reads, and whose pod's client claims `morning-briefing`
 * (`offersBriefing`). It is not a page: it starts a chat whose first message runs the briefing, the same way the
 * new-chat screen starts one, and opens it.
 * Bulk Scan forms is always offered: it runs in the hub, so nothing has to be ticked for it. Welsh translations is offered only to someone whose assistant has the plugin that runs it. Scheduled prompts are not
 * offered at all until they are built: a menu item opening a page that says "not available yet" is a dead end. A new feedback project is offered wherever prototype feedback is on; the projects themselves are in the
 * sidebar's list. The visual regression tool is offered wherever it is on, and opens on its own list of verifications. Mentions is offered to anyone a feedback comment has named: the sidebar shows its row only while one
 * is new, so this is the way back to the ones already read.
 *
 * Dismissed by Escape or a click outside, in the same shape as the chat menu: closing from the keyboard puts focus
 * back on the trigger, while a click elsewhere leaves focus where the click put it.
 */
export function WorkflowsMenu({
  welsh = false,
  briefing = false,
  feedback = false,
  visualRegression = false,
  mentions = false,
  start
}: Readonly<{ welsh?: boolean; briefing?: boolean; feedback?: boolean; visualRegression?: boolean; mentions?: boolean; start?: StartChatAction }>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Which start the menu is waiting on. Closing it moves this on, so a start that answers after the person dismissed
  // the menu neither shows an error in a menu they closed nor takes them to a chat they have moved away from.
  const attempt = useRef(0);
  const workflows = [
    ...(welsh ? [WELSH] : []),
    BULK_SCAN,
    ...(feedback ? [NEW_FEEDBACK] : []),
    ...(visualRegression ? [VISUAL_REGRESSION] : []),
    ...(mentions ? [MENTIONS] : [])
  ];

  const close = useCallback(() => {
    if (ref.current?.contains(document.activeElement)) {
      trigger.current?.focus();
    }
    attempt.current += 1;
    setOpen(false);
    setError(null);
  }, []);

  async function startBriefing(begin: StartChatAction): Promise<void> {
    attempt.current += 1;
    const mine = attempt.current;
    setStarting(true);
    setError(null);
    let result: ActionResult<{ id: string }>;
    try {
      result = await begin(briefingRequest(new Date()));
    } catch (error) {
      if (attempt.current === mine) {
        setError(actionThrew(error));
      }
      return;
    } finally {
      setStarting(false);
    }
    if (attempt.current !== mine) {
      return;
    }
    if (!result.ok) {
      // Left open with the reason, so the person can see why nothing opened and try again.
      setError(result.error);
      return;
    }
    close();
    router.push(`/assistant/${result.id}`);
  }

  useDismiss(open, ref, close);

  return (
    <div ref={ref} className="relative flex shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label="Workflows"
        title="Workflows"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        className="flex w-[44px] items-center justify-center self-stretch rounded-[10px] border border-asst-strong text-lg leading-none text-asst-muted hover:bg-asst-hover hover:text-asst-text"
      >
        <span aria-hidden="true">+</span>
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Workflows"
          className="absolute right-0 top-[calc(100%+6px)] z-30 flex w-[240px] flex-col gap-0.5 rounded-xl border border-asst-strong bg-asst-hover p-1.5 shadow-2xl"
        >
          {briefing && start !== undefined ? (
            <button
              type="button"
              role="menuitem"
              disabled={starting}
              onClick={() => void startBriefing(start)}
              className="flex flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left hover:bg-asst-active disabled:opacity-60"
            >
              <span className="text-sm">{starting ? "Starting your briefing…" : "Morning briefing"}</span>
              <span className="text-xs text-asst-faint">Today's meetings, and the mail, chats, Jira and GitHub waiting on you</span>
            </button>
          ) : null}
          {workflows.map((workflow) => (
            <Link
              key={workflow.href}
              href={workflow.href}
              role="menuitem"
              onClick={close}
              className="flex flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left hover:bg-asst-active"
            >
              <span className="text-sm">{workflow.label}</span>
              <span className="text-xs text-asst-faint">{workflow.hint}</span>
            </Link>
          ))}
          {error === null ? null : (
            <p role="alert" className="px-2.5 py-1.5 text-xs text-asst-error">
              {error}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

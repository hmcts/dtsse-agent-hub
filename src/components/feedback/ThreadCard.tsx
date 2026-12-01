"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { Timestamp } from "@/components/time/Timestamp";
import type { FeedbackThreadView } from "@/feedback/thread-store";
import { MentionInput, type MentionPerson } from "./MentionInput";
import { Badge, button, Icon } from "./shellLook";

/**
 * One comment thread, as a card in the review shell's panel and the team's comments view: who raised it and when,
 * its status, scenario and the Jira issues it went into, every comment with the people it names picked out, a reply box
 * and Resolve or Reopen. Focusing the card (choosing its heading, or any focus inside it) tells the page, which points
 * at the thread's element.
 */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `body` split into plain runs and the `@Name`s of the people the comment names, longest name first. */
export function mentionRuns(body: string, names: readonly string[]): { text: string; mention: boolean }[] {
  const wanted = [...new Set(names.filter((name) => name.trim() !== ""))].sort((left, right) => right.length - left.length);
  if (wanted.length === 0) {
    return [{ text: body, mention: false }];
  }
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])@(?:${wanted.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const runs: { text: string; mention: boolean }[] = [];
  let last = 0;
  for (const match of body.matchAll(pattern)) {
    if (match.index > last) {
      runs.push({ text: body.slice(last, match.index), mention: false });
    }
    runs.push({ text: match[0], mention: true });
    last = match.index + match[0].length;
  }
  if (last < body.length) {
    runs.push({ text: body.slice(last), mention: false });
  }
  return runs;
}

/** A comment's text with the people it names picked out. */
export function CommentBody({ body, mentions, people }: { body: string; mentions: readonly string[]; people: readonly MentionPerson[] }) {
  const names = people.filter((person) => mentions.includes(person.oid)).map((person) => person.name.trim());
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-asst-body">
      {mentionRuns(body, names).map((run, index) => (
        <Fragment key={index}>
          {run.mention ? <strong className="rounded bg-asst-accent-soft/20 px-0.5 font-semibold text-asst-accent">{run.text}</strong> : run.text}
        </Fragment>
      ))}
    </p>
  );
}

export const STATUS_WORDS: Record<FeedbackThreadView["status"], string> = { open: "Open", resolved: "Resolved", detached: "Not found on the page" };

export function ThreadCard({
  thread,
  people,
  onReply,
  onStatus,
  focused = false,
  onFocus,
  number,
  missing = false,
  where
}: {
  thread: FeedbackThreadView;
  people: readonly MentionPerson[];
  /** Answers an error to show, or null once the reply is saved. */
  onReply: (body: string) => Promise<string | null>;
  onStatus: (status: "open" | "resolved") => Promise<string | null>;
  focused?: boolean;
  onFocus?: () => void;
  /** The thread's marker number on its page, when it has one. */
  number?: number;
  /** The widget could not find the thread's element on the page as it is now. */
  missing?: boolean;
  /** The element the thread is on, in words, where nothing beside the card already shows it. */
  where?: string;
}) {
  const card = useRef<HTMLElement>(null);
  const [reply, setReply] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolved = thread.status === "resolved";
  const headingId = `thread-${thread.id}`;

  useEffect(() => {
    if (focused) {
      card.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
  }, [focused]);

  const run = async (work: () => Promise<string | null>, after?: () => void) => {
    setPending(true);
    setError(null);
    const failure = await work();
    setPending(false);
    if (failure === null) {
      after?.();
    } else {
      setError(failure);
    }
  };

  const sendReply = () => {
    const body = reply.trim();
    if (body === "" || pending) {
      return;
    }
    void run(
      () => onReply(body),
      () => setReply("")
    );
  };

  const first = thread.comments[0];
  return (
    <article
      ref={card}
      aria-labelledby={headingId}
      onFocusCapture={onFocus}
      className={`flex flex-col gap-3 rounded-xl border bg-asst-raised p-3 transition-colors ${focused ? "border-asst-accent ring-2 ring-asst-accent-line" : "border-asst-line hover:border-asst-strong"}`}
    >
      <header className="flex items-start gap-2.5">
        {number === undefined ? null : (
          <span
            aria-hidden="true"
            className={`mt-px flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${resolved ? "bg-asst-active text-asst-muted" : "bg-asst-accent text-asst-ink"}`}
          >
            {number}
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-baseline gap-2">
            <h3 id={headingId} className="min-w-0 flex-1 text-sm font-semibold text-asst-text">
              {/* Safari does not focus a button it clicks, so the click calls onFocus as well as the focus that reaches the card. */}
              <button
                type="button"
                onClick={onFocus}
                className="block w-full truncate rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-asst-accent"
              >
                {number === undefined ? null : (
                  <>
                    <span className="sr-only">{`Comment ${number}:`}</span>{" "}
                  </>
                )}
                {thread.author.name}
              </button>
            </h3>
            {first === undefined ? null : <Timestamp iso={first.createdAt} className="shrink-0 text-[11px] text-asst-faint" />}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge status={thread.status}>
              {resolved ? <Icon name="check" className="size-3" /> : null}
              {STATUS_WORDS[thread.status]}
              {resolved && thread.resolvedBy !== null ? <span className="font-normal"> by {thread.resolvedBy.name}</span> : null}
            </Badge>
            {thread.scenario === null ? null : (
              <Badge status="neutral">
                <Icon name="flag" className="size-3" />
                <span className="truncate">
                  <span className="sr-only">Scenario: </span>
                  {thread.scenario.title}
                </span>
              </Badge>
            )}
            {thread.jiraKeys.length === 0 ? null : (
              <Badge status="neutral">
                <span>In Jira {thread.jiraKeys.join(", ")}</span>
              </Badge>
            )}
          </div>
          {where === undefined ? null : <p className="truncate text-xs text-asst-muted">On {where}</p>}
        </div>
      </header>
      {missing && thread.status !== "detached" ? (
        <p className="flex items-center gap-1.5 text-xs text-asst-warn">
          <Icon name="warning" className="size-3.5" />
          This comment's element is not on the page as it is now.
        </p>
      ) : null}
      <ol className="flex flex-col gap-2.5">
        {thread.comments.map((comment, index) => (
          <li key={comment.id} className={index === 0 ? "" : "ml-1 border-l-2 border-asst-line pl-3"}>
            {index === 0 ? null : (
              <p className="mb-0.5 text-xs text-asst-faint">
                <span className="font-semibold text-asst-muted">{comment.author.name}</span> · <Timestamp iso={comment.createdAt} />
              </p>
            )}
            <CommentBody body={comment.body} mentions={comment.mentions} people={people} />
          </li>
        ))}
      </ol>
      <div className="flex flex-col gap-2 border-t border-asst-line pt-3">
        <MentionInput
          value={reply}
          onChange={setReply}
          people={people}
          label={`Reply to ${thread.author.name}`}
          placeholder="Reply…"
          rows={1}
          disabled={pending}
          onSubmit={sendReply}
        />
        {error === null ? null : (
          <p role="alert" className="text-[13px] text-asst-error">
            {error}
          </p>
        )}
        <div className="flex items-center gap-2">
          <button type="button" disabled={pending} onClick={() => void run(() => onStatus(resolved ? "open" : "resolved"))} className={button("quiet", "sm")}>
            {resolved ? null : <Icon name="check" className="size-3.5" />}
            {resolved ? "Reopen" : "Resolve"}
          </button>
          <button
            type="button"
            disabled={pending || reply.trim() === ""}
            onClick={sendReply}
            title="Reply (Ctrl+Enter)"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            className={`${button("primary", "sm")} ml-auto`}
          >
            Reply
          </button>
        </div>
      </div>
    </article>
  );
}

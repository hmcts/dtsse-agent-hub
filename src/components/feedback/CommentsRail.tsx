"use client";

import { describeElement } from "@/feedback/anchor-words";
import type { WidgetAnchor } from "@/feedback/protocol";
import type { FeedbackThreadView } from "@/feedback/thread-store";
import { MentionInput, type MentionPerson } from "./MentionInput";
import { button, Icon, Key, RAIL } from "./shellLook";
import { ThreadCard } from "./ThreadCard";

export interface ThreadActions {
  onReply: (body: string) => Promise<string | null>;
  onStatus: (status: "open" | "resolved") => Promise<string | null>;
  onFocus: () => void;
}

/**
 * The review page's right-hand side: the comment being written, then the page's threads as cards, or what to do when
 * there are none. It holds no state of its own; the shell owns the draft and the threads.
 */
export function CommentsRail({
  path,
  unavailable,
  draftAnchor,
  draftBody,
  onDraftBody,
  onSave,
  onDiscard,
  saving,
  people,
  visible,
  openCount,
  showResolved,
  onShowResolved,
  canComment,
  focused,
  missing,
  actionsFor,
  switcher
}: {
  path: string | null;
  /** The page in the frame has no widget, so `path` is the last page that had one. */
  unavailable: boolean;
  draftAnchor: WidgetAnchor | null;
  draftBody: string;
  onDraftBody: (body: string) => void;
  onSave: () => void;
  onDiscard: () => void;
  saving: boolean;
  people: readonly MentionPerson[];
  visible: readonly { thread: FeedbackThreadView; number: number }[];
  openCount: number;
  showResolved: boolean;
  onShowResolved: (show: boolean) => void;
  canComment: boolean;
  focused: string | null;
  missing: readonly string[];
  actionsFor: (thread: FeedbackThreadView) => ThreadActions;
  /** The Script and Comments switch, while a demo is open. */
  switcher?: React.ReactNode;
}) {
  return (
    <aside id="review-comments" aria-label="Comments on this page" className={`${RAIL} flex flex-col border-l border-asst-line bg-asst-panel`}>
      {switcher === undefined ? null : <div className="flex items-center border-b border-asst-line px-4 py-2.5">{switcher}</div>}
      <div className="flex items-start gap-2 border-b border-asst-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-asst-text">Comments on this page</h2>
          <p className="truncate text-xs text-asst-faint" title={unavailable ? undefined : (path ?? undefined)}>
            {railSubtitle(unavailable, path, openCount)}
          </p>
        </div>
        <label className="mt-0.5 flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-asst-muted hover:text-asst-text">
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(event) => onShowResolved(event.target.checked)}
            className="size-3.5 accent-asst-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-asst-accent"
          />
          Show resolved
        </label>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {draftAnchor === null ? null : (
          <form
            method="post"
            aria-label="New comment"
            onSubmit={(event) => {
              event.preventDefault();
              onSave();
            }}
            className="flex flex-col gap-2.5 rounded-xl border border-asst-accent bg-asst-raised p-3 shadow-lg shadow-black/10"
          >
            <p className="flex items-center gap-1.5 text-xs text-asst-muted">
              <Icon name="pointer" className="size-3.5 text-asst-accent" />
              <span className="min-w-0">
                Commenting on <span className="font-semibold text-asst-text">{describeElement(draftAnchor)}</span>
              </span>
            </p>
            <MentionInput
              value={draftBody}
              onChange={onDraftBody}
              people={people}
              label="Your comment"
              placeholder="What do you think? Type @ to name someone."
              autoFocus
              disabled={saving}
              onSubmit={onSave}
            />
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={onDiscard} className={button("quiet")}>
                Discard
              </button>
              <button type="submit" disabled={saving || draftBody.trim() === ""} className={button("primary")}>
                {saving ? "Saving…" : "Save comment"}
              </button>
            </div>
          </form>
        )}
        {visible.length === 0 && draftAnchor === null ? (
          <EmptyComments canComment={canComment} unavailable={unavailable} />
        ) : (
          <ol className="flex flex-col gap-3">
            {visible.map(({ thread, number }) => (
              <li key={thread.id}>
                <ThreadCard
                  thread={thread}
                  people={people}
                  number={number}
                  focused={focused === thread.id}
                  missing={missing.includes(thread.id)}
                  where={describeElement(thread.anchor)}
                  {...actionsFor(thread)}
                />
              </li>
            ))}
          </ol>
        )}
      </div>
    </aside>
  );
}

function railSubtitle(unavailable: boolean, path: string | null, openCount: number): string {
  if (unavailable) {
    return "Page not available for feedback";
  }
  return path === null ? "Waiting for the page" : `${openCount} open · ${path}`;
}

function EmptyComments({ canComment, unavailable }: Readonly<{ canComment: boolean; unavailable: boolean }>) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <span aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-asst-field text-asst-muted">
        <Icon name="comment" className="size-5" />
      </span>
      {canComment ? (
        <>
          <p className="text-sm font-medium text-asst-text">No comments on this page yet.</p>
          <p className="text-[13px] text-asst-muted">
            Choose Add comment, or press <Key>Alt</Key>+<Key>C</Key>, then pick the part of the page your comment is about.
          </p>
        </>
      ) : (
        <p className="text-[13px] text-asst-muted">{unavailable ? "This page is not available for feedback." : "Waiting for the page…"}</p>
      )}
    </div>
  );
}

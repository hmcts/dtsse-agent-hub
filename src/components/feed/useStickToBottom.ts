"use client";

import { useLayoutEffect, useRef } from "react";

/** How near the bottom, in pixels, still counts as reading the latest messages. */
const STICK_DISTANCE = 80;
/** Room left above an entry whose start is brought into view, so it does not sit flush against the top edge. */
const START_GAP = 12;

/** Where the entry marked `data-entry={key}` starts, as a `scrollTop` that puts it just below the top edge. */
function entryTop(scroller: HTMLElement, key: string): number | null {
  const entry = [...scroller.querySelectorAll<HTMLElement>("[data-entry]")].find((one) => one.dataset.entry === key);
  if (entry === undefined) {
    return null;
  }
  const top = entry.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  return Math.max(0, top - START_GAP);
}

/**
 * Keeps a scrolling list pinned to its newest entry while the reader is at the bottom, as a chat does, and leaves
 * it alone once they scroll up to read older ones. `content` is whatever changes when entries arrive.
 *
 * `startOf` is the key of an entry to be read from its start, such as an answer: one marked `data-entry={key}`.
 * While the reader is following, a `startOf` entry taller than the room left for it is shown from its first line
 * rather than its last, and the list then stays where it is, as though the reader had scrolled up to it. Each entry
 * is brought into view once: after that, or once the reader scrolls for themselves, it is a list like any other.
 */
export function useStickToBottom<T extends HTMLElement>(content: unknown, startOf: string | null = null) {
  const ref = useRef<T>(null);
  const stick = useRef(true);
  /** The latest `startOf`, for `onScroll`, which is not given it. */
  const anchor = useRef(startOf);
  anchor.current = startOf;
  /** The entry whose start has already been shown, or which the reader scrolled past for themselves. */
  const started = useRef<string | null>(null);
  /** Where this hook last scrolled to, so the scroll event that follows is not taken for the reader's own. */
  const placed = useRef<number | null>(null);

  function place(element: T, top: number): void {
    element.scrollTop = top;
    placed.current = element.scrollTop;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the effect must re-run when the entries change, which it does not read
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !stick.current) {
      return;
    }
    const top = startOf === null || startOf === started.current ? null : entryTop(element, startOf);
    // Only an entry that would not fit is read from its start: a shorter one is already whole at the bottom, and
    // stays pending, since an answer still being written can outgrow the room by the next change.
    if (top !== null && top < element.scrollHeight - element.clientHeight) {
      started.current = startOf;
      stick.current = false;
      place(element, top);
      return;
    }
    place(element, element.scrollHeight);
  }, [content, startOf]);

  function onScroll(): void {
    const element = ref.current;
    if (!element) {
      return;
    }
    if (placed.current !== null && Math.abs(element.scrollTop - placed.current) < 1) {
      placed.current = null;
      return;
    }
    placed.current = null;
    stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < STICK_DISTANCE;
    // The reader has taken over: the entry they are on is never pulled back into view under them.
    started.current = anchor.current;
  }

  /**
   * Follows the newest entry again whatever the reader was doing, and goes there now: for an action of their own,
   * such as sending, whose result they expect to see.
   */
  function stickNow(): void {
    stick.current = true;
    const element = ref.current;
    if (element) {
      place(element, element.scrollHeight);
    }
  }
  return { ref, onScroll, stickNow };
}

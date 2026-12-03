/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useStickToBottom } from "./useStickToBottom.ts";

function List({ entries }: { entries: string[] }) {
  const scroller = useStickToBottom<HTMLDivElement>(entries);
  return (
    <>
      <div ref={scroller.ref} onScroll={scroller.onScroll} data-testid="scroller">
        {entries.join(",")}
      </div>
      <button type="button" onClick={scroller.stickNow}>
        Send
      </button>
    </>
  );
}

/** jsdom does no layout, so the element's sizes are set by hand; `scrollHeight` grows with each entry. */
function sized(element: HTMLElement, clientHeight: number, rowHeight: number): void {
  Object.defineProperty(element, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(element, "scrollHeight", { configurable: true, get: () => (element.textContent?.split(",").length ?? 0) * rowHeight });
}

function scrollTo(element: HTMLElement, top: number): void {
  element.scrollTop = top;
  fireEvent.scroll(element);
}

afterEach(cleanup);

describe("useStickToBottom", () => {
  it("should scroll to the newest entry when entries arrive and the reader is at the bottom", () => {
    const { rerender } = render(<List entries={["a"]} />);
    const scroller = screen.getByTestId("scroller");
    sized(scroller, 100, 100);

    scrollTo(scroller, 90);
    rerender(<List entries={["a", "b", "c"]} />);

    expect(scroller.scrollTop).toBe(300);
  });

  it("should leave the scroll position alone when entries arrive and the reader has scrolled up", () => {
    const { rerender } = render(<List entries={["a", "b", "c"]} />);
    const scroller = screen.getByTestId("scroller");
    sized(scroller, 100, 100);

    scrollTo(scroller, 50);
    rerender(<List entries={["a", "b", "c", "d"]} />);

    expect(scroller.scrollTop).toBe(50);
  });

  it("should stick again when the reader scrolls back to within reach of the bottom", () => {
    const { rerender } = render(<List entries={["a", "b", "c"]} />);
    const scroller = screen.getByTestId("scroller");
    sized(scroller, 100, 100);

    scrollTo(scroller, 50);
    scrollTo(scroller, 130);
    rerender(<List entries={["a", "b", "c", "d"]} />);

    expect(scroller.scrollTop).toBe(400);
  });

  it("should go to the bottom and follow the next entries when asked to stick after the reader scrolled up", () => {
    const { rerender } = render(<List entries={["a", "b", "c"]} />);
    const scroller = screen.getByTestId("scroller");
    sized(scroller, 100, 100);

    scrollTo(scroller, 50);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(scroller.scrollTop).toBe(300);
    rerender(<List entries={["a", "b", "c", "d"]} />);
    expect(scroller.scrollTop).toBe(400);
  });
});

/**
 * Rows of `rowHeight`, the last of them `answerRows` tall and marked as the answer to read from its start. jsdom does
 * no layout, so each row reports where it sits through `getBoundingClientRect`, from the scroller's own scroll.
 */
function Answered({ entries, answer, answerRows }: { entries: string[]; answer: string | null; answerRows: number }) {
  const scroller = useStickToBottom<HTMLDivElement>(`${entries.length}:${answerRows}`, answer);
  return (
    <div ref={scroller.ref} onScroll={scroller.onScroll} data-testid="scroller">
      {entries.map((entry) => (
        <div key={entry} data-entry={entry === answer ? entry : undefined} data-rows={entry === answer ? answerRows : 1}>
          {entry}
        </div>
      ))}
    </div>
  );
}

const ROW = 100;

function laidOut(scroller: HTMLElement, clientHeight: number): void {
  const rows = () => [...scroller.children].map((row) => Number((row as HTMLElement).dataset.rows));
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => rows().reduce((sum, n) => sum + n * ROW, 0) });
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  for (const [index, row] of [...scroller.children].entries()) {
    (row as HTMLElement).getBoundingClientRect = () =>
      ({
        top:
          rows()
            .slice(0, index)
            .reduce((sum, n) => sum + n * ROW, 0) - scroller.scrollTop
      }) as DOMRect;
  }
}

describe("useStickToBottom with an answer to read from its start", () => {
  it("should show the start of an answer taller than the room left for it, and stay there as more arrives", () => {
    const { rerender } = render(<Answered entries={["a", "b"]} answer={null} answerRows={1} />);
    const scroller = screen.getByTestId("scroller");
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={5} />);
    laidOut(scroller, 200);
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={6} />);

    expect(scroller.scrollTop).toBe(200 - 12);
    fireEvent.scroll(scroller);
    rerender(<Answered entries={["a", "b", "c", "d"]} answer={null} answerRows={6} />);
    expect(scroller.scrollTop).toBe(188);
  });

  it("should go to the bottom when the answer fits, and to its start once it has outgrown the room", () => {
    const { rerender } = render(<Answered entries={["a", "b"]} answer={null} answerRows={1} />);
    const scroller = screen.getByTestId("scroller");
    laidOut(scroller, 300);
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={1} />);
    laidOut(scroller, 300);
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={2} />);

    expect(scroller.scrollTop).toBe(400);
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={5} />);
    expect(scroller.scrollTop).toBe(188);
  });

  it("should not pull the reader back to an answer's start when they scrolled to the bottom for themselves", () => {
    const { rerender } = render(<Answered entries={["a", "b"]} answer={null} answerRows={1} />);
    const scroller = screen.getByTestId("scroller");
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={1} />);
    laidOut(scroller, 300);
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={2} />);

    scrollTo(scroller, 390);
    rerender(<Answered entries={["a", "b", "c"]} answer="c" answerRows={5} />);
    expect(scroller.scrollTop).toBe(700);
  });

  it("should follow to the bottom when no entry with the answer's key is rendered", () => {
    const { rerender } = render(<Answered entries={["a"]} answer={null} answerRows={1} />);
    const scroller = screen.getByTestId("scroller");
    laidOut(scroller, 100);
    rerender(<Answered entries={["a", "b"]} answer="missing" answerRows={1} />);

    expect(scroller.scrollTop).toBe(200);
  });
});

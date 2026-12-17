/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionExpander } from "@/components/actions/ActionExpander";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(container: HTMLElement): void {
  const details = container.querySelector("details") as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("ActionExpander", () => {
  it("should show the summary and read nothing when the row has not been opened", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    render(<ActionExpander id="7" summary="run the tests" />);

    expect(screen.getByText("run the tests")).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("should read the input once and show it pretty-printed when the row is opened", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ input: { command: "ls", n: 1 } })));
    vi.stubGlobal("fetch", fetcher);
    const { container } = render(<ActionExpander id="7" summary="run" />);

    open(container);
    expect(screen.getByText("Loading the input…")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("pre")).not.toBeNull());
    open(container);
    await settle();

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("/api/ui/actions/7/input");
    expect(container.querySelector("pre")?.textContent).toBe(JSON.stringify({ command: "ls", n: 1 }, null, 2));
  });

  it("should say the read failed, and try again, when the row is opened again after a failure", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("no", { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ input: { ok: true } })));
    vi.stubGlobal("fetch", fetcher);
    const { container } = render(<ActionExpander id="7" summary="run" />);

    open(container);
    expect(await screen.findByText(/could not be read/)).toBeTruthy();
    expect(container.querySelector("pre")).toBeNull();

    open(container);
    await waitFor(() => expect(container.querySelector("pre")?.textContent).toContain('"ok": true'));

    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("should say the read failed when the request itself fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const { container } = render(<ActionExpander id="7" summary="run" />);

    open(container);

    expect(await screen.findByText(/could not be read/)).toBeTruthy();
  });
});

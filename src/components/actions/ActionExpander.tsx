"use client";

import { useState } from "react";

type Input = { state: "closed" } | { state: "loading" } | { state: "failed" } | { state: "ready"; text: string };

/**
 * An action's summary that opens to its input, pretty-printed. The list ships no inputs, so the first opening reads
 * this one's from `/api/ui/actions/{id}/input`; a failed read is tried again the next time the row is opened.
 */
export function ActionExpander({ id, summary }: { id: string; summary: string }) {
  const [input, setInput] = useState<Input>({ state: "closed" });

  async function load(): Promise<void> {
    setInput({ state: "loading" });
    try {
      const response = await fetch(`/api/ui/actions/${encodeURIComponent(id)}/input`);
      if (!response.ok) {
        throw new Error(`the input read answered ${response.status}`);
      }
      const body = (await response.json()) as { input: unknown };
      setInput({ state: "ready", text: JSON.stringify(body.input, null, 2) });
    } catch {
      setInput({ state: "failed" });
    }
  }

  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open && (input.state === "closed" || input.state === "failed")) {
          void load();
        }
      }}
    >
      <summary className="cursor-pointer break-words rounded-sm focus-visible:outline-2 focus-visible:outline-hub-link">{summary}</summary>
      <div role="status" className="mt-2 text-xs text-hub-muted">
        {input.state === "loading" ? "Loading the input…" : null}
        {input.state === "failed" ? <span className="text-red-400">The input could not be read. Close this row and open it to try again.</span> : null}
      </div>
      {input.state === "ready" ? (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the input is scrollable and holds nothing focusable, so a keyboard cannot reach it otherwise
        <pre tabIndex={0} className="mt-2 max-h-80 overflow-auto rounded-md bg-hub-raised p-3 text-xs text-hub-text">
          {input.text}
        </pre>
      ) : null}
    </details>
  );
}

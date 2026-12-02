/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScheduledPromptView } from "@/assistant/scheduled";
import { type ScheduledActions, ScheduledPrompts } from "@/components/assistant/ScheduledPrompts";
import type { ScheduledPageView } from "@/web/data";

const push = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock("@/components/live/HubStream", () => ({ useEndSession: () => () => undefined }));

afterEach(() => {
  cleanup();
  push.mockReset();
  refresh.mockReset();
});

const NOW = "2026-10-26T08:10:00.000Z";

function prompt(overrides: Partial<ScheduledPromptView> = {}): ScheduledPromptView {
  return {
    id: "p1",
    name: "Digest",
    body: "/m365:morning-briefing",
    product: "pcs",
    folderId: null,
    days: [1, 2, 3, 4, 5],
    daysLabel: "Every weekday",
    runTime: "08:00",
    timeOffered: true,
    paused: false,
    nextRun: "2026-10-27T08:00:00.000Z",
    runs: [],
    ...overrides
  };
}

function view(overrides: Partial<ScheduledPageView> = {}): ScheduledPageView {
  return { prompts: [prompt()], times: ["07:30", "08:00", "08:30"], folders: [{ id: "f1", name: "Digests" }], room: true, skills: [], ...overrides };
}

function actions(overrides: Partial<ScheduledActions> = {}): ScheduledActions {
  return {
    save: vi.fn(async () => ({ ok: true as const, confirmation: "Saved" })),
    pause: vi.fn(async () => ({ ok: true as const })),
    remove: vi.fn(async () => ({ ok: true as const })),
    runNow: vi.fn(async () => ({ ok: true as const, conversationId: "c9" })),
    ...overrides
  };
}

describe("ScheduledPrompts", () => {
  it("should open the new prompt form at once when the person has none", () => {
    render(<ScheduledPrompts view={view({ prompts: [] })} now={NOW} actions={actions()} />);

    expect(screen.getByRole("heading", { name: "New scheduled prompt" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Your scheduled prompts" })).toBeNull();
    expect((screen.getByLabelText("Time (UK)") as HTMLSelectElement).value).toBe("08:00");
    expect(screen.getAllByRole("checkbox").every((box) => (box as HTMLInputElement).checked)).toBe(true);
  });

  it("should fill the form from a template and send every field when it is saved", async () => {
    const save = vi.fn(async (_form: FormData) => ({ ok: true as const, confirmation: "Saved" }));
    render(<ScheduledPrompts view={view({ prompts: [] })} now={NOW} actions={actions({ save })} />);

    fireEvent.click(screen.getByRole("button", { name: "GitHub issue movements" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("GitHub issue movements");
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toContain("since the last run");
    fireEvent.click(screen.getByRole("checkbox", { name: "Friday" }));
    fireEvent.change(screen.getByLabelText("Put its chats in"), { target: { value: "f1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const form = save.mock.calls[0]?.[0] as FormData;
    expect(form.get("name")).toBe("GitHub issue movements");
    expect(form.getAll("days")).toEqual(["1", "2", "3", "4"]);
    expect(form.get("runTime")).toBe("08:00");
    expect(form.get("folderId")).toBe("f1");
    expect(form.has("id")).toBe(false);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "New scheduled prompt" })).toBeNull());
  });

  it("should fill in the daily digest template", () => {
    render(<ScheduledPrompts view={view({ prompts: [] })} now={NOW} actions={actions()} />);
    fireEvent.click(screen.getByRole("button", { name: "Daily digest" }));
    expect((screen.getByLabelText("Prompt") as HTMLTextAreaElement).value).toBe("/m365:morning-briefing");
  });

  it("should show when a prompt runs next, and edit it with its id and values", async () => {
    const save = vi.fn(async (_form: FormData) => ({ ok: true as const, confirmation: "Saved" }));
    render(<ScheduledPrompts view={view()} now={NOW} actions={actions({ save })} />);

    expect(screen.getByText("Every weekday at 08:00. Next run Tuesday 27 October at 08:00.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit Digest" }));
    expect(screen.getByRole("heading", { name: "Edit Digest" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Daily digest" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0]?.[0] as FormData | undefined)?.get("id")).toBe("p1");
  });

  it("should close the form without saving when it is cancelled", () => {
    render(<ScheduledPrompts view={view()} now={NOW} actions={actions()} />);
    fireEvent.click(screen.getByRole("button", { name: "New scheduled prompt" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("heading", { name: "New scheduled prompt" })).toBeNull();
  });

  it("should say there is no room for another when the person is at the limit", () => {
    render(<ScheduledPrompts view={view({ room: false })} now={NOW} actions={actions()} />);
    expect(screen.queryByRole("button", { name: "New scheduled prompt" })).toBeNull();
    expect(screen.getByText(/Delete one to add another/)).toBeTruthy();
  });

  it("should say a paused prompt is paused and one whose time is no longer offered needs a new one", () => {
    render(
      <ScheduledPrompts
        view={view({
          prompts: [prompt({ paused: true, nextRun: null }), prompt({ id: "p2", name: "Late", runTime: "18:45", timeOffered: false, nextRun: null })]
        })}
        now={NOW}
        actions={actions()}
      />
    );
    expect(screen.getByText("Every weekday at 08:00. Paused.")).toBeTruthy();
    expect(screen.getByText(/too close to the evening stop/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume Digest" })).toBeTruthy();
  });

  it("should run a prompt now and open the chat it made", async () => {
    const runNow = vi.fn(async () => ({ ok: true as const, conversationId: "c9" }));
    render(<ScheduledPrompts view={view()} now={NOW} actions={actions({ runNow })} />);

    fireEvent.click(screen.getByRole("button", { name: "Run Digest now" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/assistant/c9"));
    expect(runNow).toHaveBeenCalledWith({ id: "p1" });
  });

  it("should show why a run now was refused", async () => {
    const runNow = vi.fn(async () => ({ ok: false as const, error: "that prompt has only just run" }));
    render(<ScheduledPrompts view={view()} now={NOW} actions={actions({ runNow })} />);

    fireEvent.click(screen.getByRole("button", { name: "Run Digest now" }));

    expect((await screen.findByRole("alert")).textContent).toBe("that prompt has only just run");
    expect(push).not.toHaveBeenCalled();
  });

  it("should show a fault when an action throws", async () => {
    const pause = vi.fn(async () => {
      throw new Error("network");
    });
    render(<ScheduledPrompts view={view()} now={NOW} actions={actions({ pause })} />);

    fireEvent.click(screen.getByRole("button", { name: "Pause Digest" }));

    expect((await screen.findByRole("alert")).textContent).not.toBe("");
  });

  it("should pause, and delete only once it is confirmed", async () => {
    const pause = vi.fn(async () => ({ ok: true as const }));
    const remove = vi.fn(async () => ({ ok: true as const }));
    render(<ScheduledPrompts view={view()} now={NOW} actions={actions({ pause, remove })} />);

    fireEvent.click(screen.getByRole("button", { name: "Pause Digest" }));
    await waitFor(() => expect(pause).toHaveBeenCalledWith({ id: "p1", paused: true }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Digest" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete Digest and its run history" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith({ id: "p1" }));
    expect(refresh).toHaveBeenCalled();
  });

  it("should list a prompt's runs with a link to each chat it made", () => {
    render(
      <ScheduledPrompts
        view={view({
          prompts: [
            prompt({
              runs: [
                { id: "r1", manual: false, status: "sent", label: "Ran", detail: null, conversationId: "c1", opened: false, at: "2026-10-23T08:00:00.000Z" },
                { id: "r3", manual: false, status: "sent", label: "Ran", detail: null, conversationId: "c3", opened: true, at: "2026-10-21T08:00:00.000Z" },
                {
                  id: "r2",
                  manual: true,
                  status: "failed",
                  label: "Failed",
                  detail: "the assistant has gone",
                  conversationId: null,
                  opened: true,
                  at: "2026-10-22T09:00:00.000Z"
                }
              ]
            })
          ]
        })}
        now={NOW}
        actions={actions()}
      />
    );
    const runs = screen.getByText("Recent runs").closest("details") as HTMLElement;
    expect(
      within(runs)
        .getAllByRole("link", { name: "Open the chat" })
        .map((link) => link.getAttribute("href"))
    ).toEqual(["/assistant/c1", "/assistant/c3"]);
    expect(within(runs).getByText("the assistant has gone")).toBeTruthy();
    expect(within(runs).getByText(/run now/)).toBeTruthy();
    // Only the chat that has not been opened says so.
    expect(within(runs).getAllByText("Not opened yet")).toHaveLength(1);
  });

  it("should offer the assistant's skills on / and put the one picked in the prompt", () => {
    const skills = [
      { name: "m365:morning-briefing", description: "Your morning briefing" },
      { name: "welsh:scan", description: "Find English with no Welsh" }
    ];
    render(<ScheduledPrompts view={view({ prompts: [], skills })} now={NOW} actions={actions()} />);
    expect(screen.getByText(/or type \/ to pick a skill/)).toBeTruthy();
    const box = screen.getByLabelText("Prompt") as HTMLTextAreaElement;

    fireEvent.change(box, { target: { value: "/m365", selectionStart: 5, selectionEnd: 5 } });
    const list = screen.getByRole("listbox");
    expect(
      within(list)
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual([expect.stringContaining("/m365:morning-briefing")]);
    fireEvent.keyDown(box, { key: "Enter" });

    expect(box.value.startsWith("/m365:morning-briefing")).toBe(true);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("should not mention skills when the assistant has none", () => {
    render(<ScheduledPrompts view={view({ prompts: [] })} now={NOW} actions={actions()} />);
    expect(screen.queryByText(/type \/ to pick a skill/)).toBeNull();
  });

  it("should say a prompt has not run yet when it has no runs", () => {
    render(<ScheduledPrompts view={view()} now={NOW} actions={actions()} />);
    expect(screen.getByText("It has not run yet.")).toBeTruthy();
  });
});

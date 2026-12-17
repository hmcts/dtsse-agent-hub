/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { type ScenarioActions, ScenariosView } from "@/components/feedback/dev/ScenariosView";
import type { ScenarioView } from "@/feedback/scenario-store";
import { pageData } from "./feedback-fixtures";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }) }));

afterEach(() => {
  cleanup();
  refresh.mockReset();
  push.mockReset();
});

type Mocked = { [K in keyof ScenarioActions]: ScenarioActions[K] & Mock };

function actions(): Mocked {
  return {
    import: vi.fn().mockResolvedValue({ ok: true, groups: 1, scenarios: 2 }),
    update: vi.fn().mockResolvedValue({ ok: true }),
    remove: vi.fn().mockResolvedValue({ ok: true }),
    move: vi.fn().mockResolvedValue({ ok: true }),
    test: vi
      .fn()
      .mockResolvedValue({ ok: true, result: { status: "passed", stepsCompleted: 2, stepCount: 2, durationMs: 4321, error: null, startPath: "/begin" } }),
    setSecret: vi.fn().mockResolvedValue({ ok: true, names: ["PASSWORD", "TOKEN"] }),
    clearSecret: vi.fn().mockResolvedValue({ ok: true, names: [] }),
    generate: vi.fn().mockResolvedValue({ ok: true, id: "conv-9" }),
    addEpic: vi.fn().mockResolvedValue({ ok: true, id: "g2", imported: null }),
    importStories: vi.fn().mockResolvedValue({ ok: true, added: 2, updated: 12, skipped: 1, left: 0, truncated: false, incomplete: false }),
    renameEpic: vi.fn().mockResolvedValue({ ok: true }),
    removeEpic: vi.fn().mockResolvedValue({ ok: true }),
    moveEpic: vi.fn().mockResolvedValue({ ok: true }),
    fetchStory: vi.fn().mockResolvedValue({
      ok: true,
      story: {
        jiraKey: "HDPI-9",
        title: "From Jira",
        story: "As a clerk",
        acceptanceCriteria: [{ title: "AC01: it works", gherkin: "Given x" }],
        epicKey: "HDPI-1"
      }
    }),
    addScenario: vi.fn().mockResolvedValue({ ok: true })
  } as unknown as Mocked;
}

function scenario(id: string, title: string): ScenarioView {
  return {
    id,
    groupId: "g1",
    linkId: "l1",
    linkLabel: "Round 1",
    title,
    jiraKey: id === "s1" ? "HDPI-2" : null,
    story: "As a landlord",
    background: "",
    acceptanceCriteria: [],
    recipe: { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" },
    startPath: "/begin",
    demo: null,
    position: 0,
    lastRunStatus: null,
    lastRunAt: null,
    lastRunError: null
  };
}

function data(archived = false, withGroups = true, lastRun: Partial<ScenarioView> = {}) {
  const base = pageData();
  return {
    project: { ...base.project, archivedAt: archived ? "2026-01-01T00:00:00Z" : null },
    groups: withGroups
      ? [{ id: "g1", title: "Make a claim", jiraKey: "HDPI-1", position: 0, scenarios: [{ ...scenario("s1", "First"), ...lastRun }, scenario("s2", "Second")] }]
      : [],
    secretNames: ["PASSWORD"],
    generations: [] as {
      id: string;
      authorName: string;
      own: boolean;
      conversationId: string | null;
      title: string | null;
      inputs: { jiraKeys: string[]; sources: string[]; linkLabel: string | null };
      createdAt: string;
    }[]
  };
}

describe("ScenariosView", () => {
  it("should list each group and scenario with its link, start path and that it is not tested", () => {
    render(<ScenariosView data={data()} actions={actions()} />);

    expect(screen.getByText("Make a claim", { selector: "summary" }).textContent).toContain("HDPI-1");
    expect(screen.getByRole("link", { name: "HDPI-1" }).getAttribute("href")).toBe("https://hmcts.atlassian.net/browse/HDPI-1");
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.getAllByText("Not tested")).toHaveLength(2);
    expect(screen.getAllByText("/begin")).toHaveLength(2);
    expect(screen.getByText(/replaces every group/)).toBeTruthy();
  });

  it("should offer no controls on an archived project", () => {
    render(<ScenariosView data={data(true)} actions={actions()} />);

    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("should say there are none, without a warning about replacing", () => {
    render(<ScenariosView data={data(false, false)} actions={actions()} />);

    expect(screen.getByRole("heading", { name: "Add an epic to start" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add a user story" })).toBeNull();
    expect(screen.queryByText(/replaces every group/)).toBeNull();
  });

  it("should move a scenario, and not the first up or the last down", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    const ups = screen.getAllByRole("button", { name: "Move up" }) as HTMLButtonElement[];
    const downs = screen.getAllByRole("button", { name: "Move down" }) as HTMLButtonElement[];
    expect(ups[0]?.disabled).toBe(true);
    expect(downs[1]?.disabled).toBe(true);
    fireEvent.click(ups[1] as HTMLElement);
    await waitFor(() => expect(a.move).toHaveBeenCalledWith({ scenarioId: "s2", direction: "up" }));
    fireEvent.click(downs[0] as HTMLElement);
    await waitFor(() => expect(a.move).toHaveBeenCalledWith({ scenarioId: "s1", direction: "down" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("should delete only after a confirmation, and show a refusal", async () => {
    const a = actions();
    a.remove.mockResolvedValueOnce({ ok: false, error: "that project is archived" });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
    expect(a.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("that project is archived"));
    expect(a.remove).toHaveBeenCalledWith({ scenarioId: "s1" });
  });

  it("should save an edit with the recipe as typed, then refresh", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0] as HTMLElement);
    const editor = within(screen.getByRole("button", { name: "Save scenario" }).closest("form") as HTMLElement);
    fireEvent.change(editor.getByLabelText("Title"), { target: { value: "Renamed" } });
    fireEvent.change(editor.getByLabelText("Story"), { target: { value: "New story" } });
    fireEvent.change(editor.getByLabelText("Background"), { target: { value: "Given x" } });
    fireEvent.change(editor.getByLabelText("Recipe (JSON)"), { target: { value: "{}" } });
    fireEvent.click(screen.getByRole("button", { name: "Save scenario" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(a.update).toHaveBeenCalledWith({
      scenarioId: "s1",
      patch: { title: "Renamed", story: "New story", background: "Given x", recipe: "{}" }
    });
    expect(screen.queryByRole("button", { name: "Save scenario" })).toBeNull();
  });

  it("should keep the editor open and show what the server refused", async () => {
    const a = actions();
    a.update.mockResolvedValueOnce({ ok: false, error: "recipe: that is not valid JSON" });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Save scenario" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("recipe: that is not valid JSON"));
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0] as HTMLElement);
    expect(screen.queryByRole("button", { name: "Save scenario" })).toBeNull();
  });

  it("should import the pasted JSON and report what was made", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    const button = screen.getByRole("button", { name: "Import" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Scenarios as JSON"), { target: { value: '{"groups":[]}' } });
    fireEvent.click(button);

    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Imported 2 scenarios in 1 group."));
    expect(a.import).toHaveBeenCalledWith({ projectId: expect.any(String), json: '{"groups":[]}' });
    expect(refresh).toHaveBeenCalled();
  });

  it("should show every line of an import refusal", async () => {
    const a = actions();
    a.import.mockResolvedValueOnce({ ok: false, error: "groups.0.title: too small\ngroups.0.scenarios.0.recipe.start: {{x}} is not defined" });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.change(screen.getByLabelText("Scenarios as JSON"), { target: { value: "{}" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("{{x}} is not defined"));
  });

  it("should show how the last try went, and why it failed", () => {
    render(
      <ScenariosView
        data={data(false, true, { lastRunStatus: "failed", lastRunAt: "2026-01-02T10:03:00Z", lastRunError: "click Continue: timed out" })}
        actions={actions()}
      />
    );

    expect(screen.getByText(/^Failed /).textContent).toContain("2 Jan");
    expect(screen.getByText("click Continue: timed out")).toBeTruthy();
    expect(screen.getAllByText("Not tested")).toHaveLength(1);
  });

  it("should show a passed try", () => {
    render(<ScenariosView data={data(false, true, { lastRunStatus: "passed", lastRunAt: "2026-01-02T10:03:00Z" })} actions={actions()} />);

    expect(screen.getByText(/^Passed /)).toBeTruthy();
  });

  it("should test a scenario, showing it pending and then what the runner found", async () => {
    const a = actions();
    let finish: (value: unknown) => void = () => undefined;
    a.test.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    render(<ScenariosView data={data(false, true, { lastRunStatus: "passed", lastRunAt: "2026-01-02T10:03:00Z" })} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Test" })[0] as HTMLElement);
    expect(await screen.findByRole("button", { name: "Testing…" })).toBeTruthy();
    expect(screen.getByText("Testing…", { selector: "span" })).toBeTruthy();
    expect(a.test).toHaveBeenCalledWith({ scenarioId: "s1" });

    finish({ ok: true, result: { status: "passed", stepsCompleted: 2, stepCount: 2, durationMs: 4321, error: null, startPath: "/begin" } });
    expect(await screen.findByText(/2 of 2 steps in 4.3s · lands at \/begin/)).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it("should show a first test as the badge, not as Not tested, and a fresh result over the recorded one", async () => {
    const a = actions();
    a.test.mockResolvedValueOnce({ ok: true, result: { status: "passed", stepsCompleted: 1, stepCount: 1, durationMs: 100, error: null, startPath: null } });
    a.test.mockResolvedValueOnce({ ok: true, result: { status: "failed", stepsCompleted: 0, stepCount: 1, durationMs: 100, error: "boom", startPath: null } });
    render(<ScenariosView data={data(false, true, { lastRunStatus: "failed", lastRunAt: "2026-01-02T10:03:00Z", lastRunError: "old" })} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Test" })[1] as HTMLElement);
    expect(await screen.findByText(/^Passed /)).toBeTruthy();
    expect(screen.queryAllByText("Not tested")).toHaveLength(0);

    fireEvent.click(screen.getAllByRole("button", { name: "Test" })[0] as HTMLElement);
    expect(await screen.findByText("boom")).toBeTruthy();
    expect(screen.queryByText("old")).toBeNull();
    expect(screen.getByText(/^Failed /).textContent).not.toContain("2 Jan");
  });

  it("should show the error of a try that failed, and one the runner could not make", async () => {
    const a = actions();
    a.test.mockResolvedValueOnce({
      ok: true,
      result: { status: "failed", stepsCompleted: 1, stepCount: 3, durationMs: 900, error: "expected h1 to be visible", startPath: null }
    });
    a.test.mockResolvedValueOnce({ ok: false, error: "the scenario runner is not configured" });
    render(<ScenariosView data={data(false, true, { lastRunStatus: "failed", lastRunAt: "2026-01-02T10:03:00Z", lastRunError: "old" })} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Test" })[0] as HTMLElement);
    expect(await screen.findByText("expected h1 to be visible")).toBeTruthy();
    expect(screen.getByText(/1 of 3 steps in 0.9s/)).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "Test" })[1] as HTMLElement);
    expect((await screen.findByRole("alert")).textContent).toBe("the scenario runner is not configured");
  });

  it("should offer no Test button on an archived project", () => {
    render(<ScenariosView data={data(true)} actions={actions()} />);

    expect(screen.queryByRole("button", { name: "Test" })).toBeNull();
    expect(screen.queryByText("Secrets")).toBeNull();
  });

  it("should list the secret names and never a value, and clear one", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    expect(screen.getByText("PASSWORD")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear PASSWORD" }));
    await waitFor(() => expect(a.clearSecret).toHaveBeenCalledWith({ projectId: "p1", name: "PASSWORD" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("should set a secret with a hidden value, then empty the form", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    const set = screen.getByRole("button", { name: "Set secret" }) as HTMLButtonElement;
    expect(set.disabled).toBe(true);
    const value = screen.getByLabelText("Secret value") as HTMLInputElement;
    expect(value.type).toBe("password");
    fireEvent.change(screen.getByLabelText("Secret name"), { target: { value: "TOKEN" } });
    fireEvent.change(value, { target: { value: "s3cret" } });
    fireEvent.click(set);

    await waitFor(() => expect(a.setSecret).toHaveBeenCalledWith({ projectId: "p1", name: "TOKEN", value: "s3cret" }));
    await waitFor(() => expect(value.value).toBe(""));
    expect((screen.getByLabelText("Secret name") as HTMLInputElement).value).toBe("");
  });

  it("should keep what was typed and show the refusal when a secret is refused", async () => {
    const a = actions();
    a.setSecret.mockResolvedValueOnce({ ok: false, error: "name: must be 1 to 60 letters" });
    render(<ScenariosView data={{ ...data(), secretNames: [] }} actions={a} />);

    expect(screen.getByText("None set.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Secret name"), { target: { value: "bad name" } });
    fireEvent.change(screen.getByLabelText("Secret value"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Set secret" }));

    expect((await screen.findByRole("alert")).textContent).toBe("name: must be 1 to 60 letters");
    expect((screen.getByLabelText("Secret name") as HTMLInputElement).value).toBe("bad name");
  });
});

function bare(over: Partial<ScenarioView> = {}): ScenarioView {
  return { ...scenario("s3", "Bare story"), recipe: null, startPath: null, ...over };
}

function withBare() {
  const base = data();
  const [group] = base.groups;
  return { ...base, groups: [{ ...(group as NonNullable<typeof group>), scenarios: [...(group?.scenarios ?? []), bare()] }] };
}

describe("ScenariosView epics and stories", () => {
  it("should show a story with no set-up as such, with Test off, and say an epic with no stories has none", () => {
    const base = withBare();
    render(
      <ScenariosView
        data={{ ...base, groups: [...base.groups, { id: "g2", title: "Empty epic", jiraKey: null, position: 1, scenarios: [] }] }}
        actions={actions()}
      />
    );

    expect(screen.getByText("No set-up yet")).toBeTruthy();
    const tests = screen.getAllByRole("button", { name: "Test" }) as HTMLButtonElement[];
    expect(tests.map((button) => button.disabled)).toEqual([false, false, true]);
    expect(screen.getByText("No stories yet.")).toBeTruthy();
  });

  it("should add an epic by name", async () => {
    const a = actions();
    render(<ScenariosView data={data(false, false)} actions={a} />);

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Claims" } });
    fireEvent.click(screen.getByRole("button", { name: "Add epic" }));

    await waitFor(() => expect(a.addEpic).toHaveBeenCalledWith({ projectId: "p1", title: "Claims", jira: "", importStories: false }));
    expect((await screen.findByRole("status")).textContent).toBe("Epic added.");
    expect(refresh).toHaveBeenCalled();
  });

  it("should offer to import stories only once a Jira link or key is given, ticked by default, and say how many came in", async () => {
    const a = actions();
    a.addEpic.mockResolvedValueOnce({ ok: true, id: "g2", imported: { added: 4, updated: 0, skipped: 0, truncated: true, incomplete: false } });
    render(<ScenariosView data={data(false, false)} actions={a} />);

    expect(screen.queryByLabelText("Import its user stories as scenarios")).toBeNull();
    fireEvent.change(screen.getByLabelText("Jira epic link or key"), { target: { value: "https://hmcts.atlassian.net/browse/HDPI-7" } });
    const box = screen.getByLabelText("Import its user stories as scenarios") as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Add epic" }));

    await waitFor(() =>
      expect(a.addEpic).toHaveBeenCalledWith({ projectId: "p1", title: "", jira: "https://hmcts.atlassian.net/browse/HDPI-7", importStories: true })
    );
    expect((await screen.findByRole("status")).textContent).toContain("Added 4 stories from Jira.");
    expect(screen.getByRole("status").textContent).toContain("more stories than can be imported at once");
  });

  it("should not import when the box is cleared, and link a bad Jira value to its field", async () => {
    const a = actions();
    render(<ScenariosView data={data(false, false)} actions={a} />);

    const link = screen.getByLabelText("Jira epic link or key");
    fireEvent.change(link, { target: { value: "not a key" } });
    expect(link.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById((link.getAttribute("aria-describedby") ?? "").split(" ")[1] as string)?.textContent).toContain("Enter a Jira link");
    expect(screen.queryByLabelText("Import its user stories as scenarios")).toBeNull();

    fireEvent.change(link, { target: { value: "hdpi-7" } });
    fireEvent.click(screen.getByLabelText("Import its user stories as scenarios"));
    fireEvent.click(screen.getByRole("button", { name: "Add epic" }));

    await waitFor(() => expect(a.addEpic).toHaveBeenCalledWith(expect.objectContaining({ jira: "hdpi-7", importStories: false })));
  });

  it("should ask for a name or a link, and show the lookup error, when adding an epic", async () => {
    const a = actions();
    a.addEpic.mockResolvedValueOnce({ ok: false, error: "Your assistant is not signed in to Atlassian" });
    render(<ScenariosView data={data(false, false)} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Add epic" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Name the epic, or give its Jira link or key.");
    expect(a.addEpic).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Jira epic link or key"), { target: { value: "HDPI-7" } });
    fireEvent.click(screen.getByRole("button", { name: "Add epic" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Your assistant is not signed in to Atlassian"));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("should import an epic's stories again and say how many were updated, added and in another epic", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Import stories from Jira" }));

    await waitFor(() => expect(a.importStories).toHaveBeenCalledWith({ groupId: "g1" }));
    expect((await screen.findByRole("status")).textContent).toBe("Updated 12 stories and added 2 from Jira; 1 was already in another epic.");
  });

  it("should offer the Jira import only for an epic with a key", () => {
    const base = data();
    render(
      <ScenariosView data={{ ...base, groups: [{ ...(base.groups[0] as NonNullable<(typeof base.groups)[number]>), jiraKey: null }] }} actions={actions()} />
    );

    expect(screen.queryByRole("button", { name: "Import stories from Jira" })).toBeNull();
  });

  it("should write set-ups with the Assistant at once, and go to the conversation, when no story has one", async () => {
    const a = actions();
    const base = withBare();
    const [group] = base.groups;
    const none = { ...base, groups: [{ ...(group as NonNullable<typeof group>), scenarios: [bare({ id: "s3" }), bare({ id: "s4", title: "Other" })] }] };
    render(<ScenariosView data={none} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Write set-ups with the Assistant" }));

    await waitFor(() => expect(a.generate).toHaveBeenCalledWith({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: false }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/assistant/conv-9"));
  });

  it("should write only the missing set-ups by default, and offer to replace the existing ones too, when some stories have one", async () => {
    const a = actions();
    render(<ScenariosView data={withBare()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Write set-ups with the Assistant" }));

    expect(a.generate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Write the missing and replace 2 existing set-ups" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write the 1 missing set-up" }));

    await waitFor(() => expect(a.generate).toHaveBeenCalledWith({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: false }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/assistant/conv-9"));
  });

  it("should rewrite every set-up when the missing and existing are chosen together, and not when it is kept", async () => {
    const a = actions();
    render(<ScenariosView data={withBare()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Write set-ups with the Assistant" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.getByRole("button", { name: "Write set-ups with the Assistant" })).toBeTruthy();
    expect(a.generate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Write set-ups with the Assistant" }));
    fireEvent.click(screen.getByRole("button", { name: "Write the missing and replace 2 existing set-ups" }));

    await waitFor(() => expect(a.generate).toHaveBeenCalledWith({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: true }));
  });

  it("should close the replace confirmation when stories are imported from Jira while it is open", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Rewrite set-ups with the Assistant" }));
    expect(screen.getByRole("button", { name: "Confirm replacing 2 existing set-ups" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import stories from Jira" }));

    await waitFor(() => expect(a.importStories).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm replacing 2 existing set-ups" })).toBeNull());
    expect(screen.getByRole("button", { name: "Rewrite set-ups with the Assistant" })).toBeTruthy();
  });

  it("should offer to rewrite the set-ups, only after a confirmation that names how many are replaced, when every story has one", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);
    expect(screen.queryByRole("button", { name: "Write set-ups with the Assistant" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Rewrite set-ups with the Assistant" }));

    expect(a.generate).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Write the/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirm replacing 2 existing set-ups" }));

    await waitFor(() => expect(a.generate).toHaveBeenCalledWith({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: true }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/assistant/conv-9"));
  });

  it("should show Starting on the missing set-ups button alone, and disable every button, when it was the one clicked", async () => {
    const a = actions();
    a.generate.mockReturnValue(new Promise(() => {}));
    render(<ScenariosView data={withBare()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Write set-ups with the Assistant" }));
    fireEvent.click(screen.getByRole("button", { name: "Write the 1 missing set-up" }));

    const starting = await screen.findByRole("button", { name: "Starting…" });
    expect(starting.getAttribute("aria-busy")).toBe("true");
    const replace = screen.getByRole("button", { name: "Write the missing and replace 2 existing set-ups" }) as HTMLButtonElement;
    expect(replace.getAttribute("aria-busy")).toBe("false");
    expect(replace.disabled).toBe(true);
    expect((starting as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Keep" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("should show Starting on the replace button alone, and disable every button, when it was the one clicked", async () => {
    const a = actions();
    a.generate.mockReturnValue(new Promise(() => {}));
    render(<ScenariosView data={withBare()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Write set-ups with the Assistant" }));
    fireEvent.click(screen.getByRole("button", { name: "Write the missing and replace 2 existing set-ups" }));

    const starting = await screen.findByRole("button", { name: "Starting…" });
    expect(starting.getAttribute("aria-busy")).toBe("true");
    const missing = screen.getByRole("button", { name: "Write the 1 missing set-up" }) as HTMLButtonElement;
    expect(missing.getAttribute("aria-busy")).toBe("false");
    expect(missing.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Keep" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("should show Starting on the confirm button, when every story has a set-up and replacing is confirmed", async () => {
    const a = actions();
    a.generate.mockReturnValue(new Promise(() => {}));
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Rewrite set-ups with the Assistant" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm replacing 2 existing set-ups" }));

    const starting = await screen.findByRole("button", { name: "Starting…" });
    expect(starting.getAttribute("aria-busy")).toBe("true");
    expect((starting as HTMLButtonElement).disabled).toBe(true);
  });

  it("should offer no Assistant button when the epic has no stories or the project has no live link", () => {
    const base = data();
    const empty = { ...base, groups: [{ id: "g2", title: "Empty epic", jiraKey: null, position: 0, scenarios: [] }] };
    const { unmount } = render(<ScenariosView data={empty} actions={actions()} />);
    expect(screen.queryByRole("button", { name: /set-ups with the Assistant/ })).toBeNull();
    unmount();

    const link = base.project.links[0] as (typeof base.project.links)[number];
    render(<ScenariosView data={{ ...base, project: { ...base.project, links: [{ ...link, revokedAt: "2026-01-01T00:00:00Z" }] } }} actions={actions()} />);
    expect(screen.queryByRole("button", { name: /set-ups with the Assistant/ })).toBeNull();
  });

  it("should say nothing changed when an import finds every story as it was", async () => {
    const a = actions();
    a.importStories.mockResolvedValueOnce({ ok: true, added: 0, updated: 0, skipped: 0, left: 0, truncated: false, incomplete: false });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Import stories from Jira" }));

    expect((await screen.findByRole("status")).textContent).toBe("Nothing changed in Jira.");
  });

  it("should say how many stories did not fit when an import leaves some out", async () => {
    const a = actions();
    a.importStories.mockResolvedValueOnce({ ok: true, added: 100, updated: 0, skipped: 0, left: 5, truncated: false, incomplete: false });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Import stories from Jira" }));

    expect((await screen.findByRole("status")).textContent).toContain("5 stories did not fit in the epic or the project");
  });

  it("should not say nothing changed when an import only leaves stories out", async () => {
    const a = actions();
    a.importStories.mockResolvedValueOnce({ ok: true, added: 0, updated: 0, skipped: 0, left: 5, truncated: false, incomplete: false });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Import stories from Jira" }));

    expect((await screen.findByRole("status")).textContent).toBe(
      "No stories were updated or added. 5 stories did not fit in the epic or the project; make room, then import again."
    );
  });

  it("should not say nothing changed when the epic was read only in part", async () => {
    const a = actions();
    a.importStories.mockResolvedValueOnce({ ok: true, added: 0, updated: 0, skipped: 0, left: 0, truncated: true, incomplete: false });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Import stories from Jira" }));

    expect((await screen.findByRole("status")).textContent).toBe("No stories were updated or added. The epic has more stories than can be imported at once.");
  });

  it("should say Jira could not be read for the rest, and to import again, when a later page fails", async () => {
    const a = actions();
    a.importStories.mockResolvedValueOnce({ ok: true, added: 3, updated: 0, skipped: 0, left: 0, truncated: false, incomplete: true });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Import stories from Jira" }));

    expect((await screen.findByRole("status")).textContent).toBe(
      "Added 3 stories from Jira. Jira could not be read for the rest of the epic's stories; import again to add them."
    );
  });

  it("should say no stories were found when a new epic imports none, and when they are all in other epics", async () => {
    const a = actions();
    a.addEpic.mockResolvedValueOnce({ ok: true, id: "g2", imported: { added: 0, updated: 0, skipped: 0, left: 0, truncated: false, incomplete: false } });
    a.addEpic.mockResolvedValueOnce({ ok: true, id: "g3", imported: { added: 0, updated: 0, skipped: 3, left: 0, truncated: false, incomplete: false } });
    render(<ScenariosView data={data(false, false)} actions={a} />);
    fireEvent.change(screen.getByLabelText("Jira epic link or key"), { target: { value: "HDPI-7" } });

    fireEvent.click(screen.getByRole("button", { name: "Add epic" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Epic added. No stories were found in Jira."));

    fireEvent.change(screen.getByLabelText("Jira epic link or key"), { target: { value: "HDPI-8" } });
    fireEvent.click(screen.getByRole("button", { name: "Add epic" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Epic added. Its 3 stories are already in other epics."));
  });

  it("should show a refusal when the Assistant refuses to start", async () => {
    const a = actions();
    a.generate.mockResolvedValueOnce({ ok: false, error: "Connect GitHub and Claude to start chatting" });
    render(<ScenariosView data={withBare()} actions={a} />);
    fireEvent.click(screen.getByRole("button", { name: "Write set-ups with the Assistant" }));
    fireEvent.click(screen.getByRole("button", { name: "Write the 1 missing set-up" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Connect GitHub and Claude to start chatting");
    expect(push).not.toHaveBeenCalled();
  });

  it("should rename an epic, delete it only after a confirmation, and move it", async () => {
    const a = actions();
    const base = data();
    const second = { id: "g2", title: "Second epic", jiraKey: null, position: 1, scenarios: [] };
    render(<ScenariosView data={{ ...base, groups: [...base.groups, second] }} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0] as HTMLElement);
    fireEvent.change(screen.getByLabelText("Epic name"), { target: { value: "Claims" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(a.renameEpic).toHaveBeenCalledWith({ groupId: "g1", title: "Claims" }));
    await waitFor(() => expect(screen.queryByLabelText("Epic name")).toBeNull());

    expect((screen.getByRole("button", { name: "Move Make a claim up" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Move Second epic down" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Move Second epic up" }));
    await waitFor(() => expect(a.moveEpic).toHaveBeenCalledWith({ groupId: "g2", direction: "up" }));

    fireEvent.click(screen.getByRole("button", { name: "Delete Make a claim" }));
    expect(a.removeEpic).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete of 2 stories" }));
    await waitFor(() => expect(a.removeEpic).toHaveBeenCalledWith({ groupId: "g1" }));
  });

  it("should move an epic down, show why a move was refused, and keep an epic when the delete is called off", async () => {
    const a = actions();
    a.moveEpic.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, error: "that epic is gone" });
    const base = data();
    const second = { id: "g2", title: "Second epic", jiraKey: null, position: 1, scenarios: [] };
    render(<ScenariosView data={{ ...base, groups: [...base.groups, second] }} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Move Make a claim down" }));
    await waitFor(() => expect(a.moveEpic).toHaveBeenCalledWith({ groupId: "g1", direction: "down" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Move Make a claim down" }));
    expect((await screen.findByRole("alert")).textContent).toBe("that epic is gone");

    fireEvent.click(screen.getByRole("button", { name: "Delete Make a claim" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.getByRole("button", { name: "Delete Make a claim" })).toBeTruthy();
    expect(a.removeEpic).not.toHaveBeenCalled();
  });

  it("should add a story to the epic chosen in the form, with its background", async () => {
    const a = actions();
    const base = data();
    const second = { id: "g2", title: "Second epic", jiraKey: null, position: 1, scenarios: [] };
    render(<ScenariosView data={{ ...base, groups: [...base.groups, second] }} actions={a} />);

    const form = within(screen.getByRole("heading", { name: "Add a user story" }).closest("form") as HTMLElement);
    fireEvent.change(form.getByLabelText("Epic (required)"), { target: { value: "g2" } });
    fireEvent.change(form.getByLabelText("Title"), { target: { value: "T" } });
    fireEvent.change(form.getByLabelText("Story"), { target: { value: "S" } });
    fireEvent.change(form.getByLabelText("Background"), { target: { value: "Given a claim" } });
    fireEvent.click(form.getByRole("button", { name: "Add story" }));

    await waitFor(() => expect(a.addScenario).toHaveBeenCalledWith({ groupId: "g2", scenario: expect.objectContaining({ background: "Given a claim" }) }));
  });

  it("should add a story to a chosen epic with criteria rows, and clear the form", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    const form = within(screen.getByRole("heading", { name: "Add a user story" }).closest("form") as HTMLElement);
    fireEvent.change(form.getByLabelText("Title"), { target: { value: "A new story" } });
    fireEvent.change(form.getByLabelText("Story"), { target: { value: "As a clerk" } });
    fireEvent.click(form.getByRole("button", { name: "Add a criterion" }));
    fireEvent.change(form.getByLabelText("Criterion 1 title"), { target: { value: "AC1" } });
    fireEvent.change(form.getByLabelText("Criterion 1 Gherkin"), { target: { value: "Given x" } });
    fireEvent.click(form.getByRole("button", { name: "Add a criterion" }));
    fireEvent.click(form.getByRole("button", { name: "Remove criterion 2" }));
    fireEvent.click(form.getByRole("button", { name: "Add story" }));

    await waitFor(() =>
      expect(a.addScenario).toHaveBeenCalledWith({
        groupId: "g1",
        scenario: {
          title: "A new story",
          jiraKey: "",
          story: "As a clerk",
          background: "",
          linkId: "",
          acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }]
        }
      })
    );
    expect((await screen.findAllByRole("status"))[0]?.textContent).toBe("Story added. It has no set-up yet.");
    expect((form.getByLabelText("Story") as HTMLTextAreaElement).value).toBe("");
  });

  it("should need a title and story, show a refusal, and offer a link choice only when there are several", async () => {
    const a = actions();
    a.addScenario.mockResolvedValueOnce({ ok: false, error: "HDPI-9 is already a story in this project" });
    const base = data();
    const link = base.project.links[0] as (typeof base.project.links)[number];
    render(
      <ScenariosView data={{ ...base, project: { ...base.project, links: [link, { ...link, id: "l9", label: "Round 2", revokedAt: null }] } }} actions={a} />
    );

    const form = within(screen.getByRole("heading", { name: "Add a user story" }).closest("form") as HTMLElement);
    fireEvent.click(form.getByRole("button", { name: "Add story" }));
    expect((await form.findByRole("alert")).textContent).toBe("Give the story a title and its text.");

    fireEvent.change(form.getByLabelText("Link to try it on"), { target: { value: "l9" } });
    fireEvent.change(form.getByLabelText("Title"), { target: { value: "T" } });
    fireEvent.change(form.getByLabelText("Story"), { target: { value: "S" } });
    fireEvent.click(form.getByRole("button", { name: "Add story" }));
    await waitFor(() => expect(form.getByRole("alert").textContent).toBe("HDPI-9 is already a story in this project"));
    expect(a.addScenario).toHaveBeenCalledWith({ groupId: "g1", scenario: expect.objectContaining({ linkId: "l9" }) });
  });

  it("should fill the story form from Jira, choose the epic it is under, and show a lookup error", async () => {
    const a = actions();
    const base = data();
    const second = { id: "g2", title: "Second epic", jiraKey: "HDPI-1x", position: 1, scenarios: [] };
    render(<ScenariosView data={{ ...base, groups: [second, ...base.groups] }} actions={a} />);

    const form = within(screen.getByRole("heading", { name: "Add a user story" }).closest("form") as HTMLElement);
    expect((form.getByRole("button", { name: "Fetch" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.getByLabelText("Jira story link or key (optional)"), { target: { value: "https://hmcts.atlassian.net/browse/HDPI-9" } });
    fireEvent.click(form.getByRole("button", { name: "Fetch" }));

    await waitFor(() => expect((form.getByLabelText("Title") as HTMLInputElement).value).toBe("From Jira"));
    expect((form.getByLabelText("Story") as HTMLTextAreaElement).value).toBe("As a clerk");
    expect((form.getByLabelText("Criterion 1 title") as HTMLInputElement).value).toBe("AC01: it works");
    expect((form.getByLabelText("Jira story link or key (optional)") as HTMLInputElement).value).toBe("HDPI-9");
    expect((form.getByLabelText("Epic (required)") as HTMLSelectElement).value).toBe("g1");
    expect(a.fetchStory).toHaveBeenCalledWith({ projectId: "p1", jira: "https://hmcts.atlassian.net/browse/HDPI-9" });

    a.fetchStory.mockResolvedValueOnce({ ok: false, error: "Jira did not answer in time. Try again in a moment." });
    fireEvent.click(form.getByRole("button", { name: "Fetch" }));
    expect((await form.findByRole("alert")).textContent).toBe("Jira did not answer in time. Try again in a moment.");
  });

  it("should offer no forms on an archived project", () => {
    render(<ScenariosView data={data(true)} actions={actions()} />);

    expect(screen.queryByRole("heading", { name: "Add an epic" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Add a user story" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Import stories from Jira" })).toBeNull();
  });

  it("should export the current scenarios as JSON under Advanced", () => {
    render(<ScenariosView data={withBare()} actions={actions()} />);

    const exported = (screen.getByLabelText("Export as JSON") as HTMLTextAreaElement).value;
    expect(JSON.parse(exported).groups[0].scenarios).toHaveLength(3);
    expect(JSON.parse(exported).groups[0].scenarios[2]).not.toHaveProperty("recipe");
  });

  it("should save a story's first recipe from the editor, and send none when it is left empty", async () => {
    const a = actions();
    render(<ScenariosView data={withBare()} actions={a} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[2] as HTMLElement);
    const editor = within(screen.getByRole("button", { name: "Save scenario" }).closest("form") as HTMLElement);
    fireEvent.click(editor.getByRole("button", { name: "Save scenario" }));
    await waitFor(() => expect(a.update).toHaveBeenCalledWith({ scenarioId: "s3", patch: expect.not.objectContaining({ recipe: expect.anything() }) }));
  });
});

describe("ScenariosView generation", () => {
  it("should start a generation from the epics and stories typed, and go to its conversation", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.change(screen.getByLabelText("Jira epic keys"), { target: { value: "hdpi-100, HDPI-200" } });
    fireEvent.change(screen.getByLabelText("Stories (.feature or Markdown)"), { target: { value: "Rule: start" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate scenarios" }));

    await waitFor(() => expect(a.generate).toHaveBeenCalledWith({ projectId: "p1", jiraKeys: ["HDPI-100", "HDPI-200"], stories: "Rule: start", sources: [] }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/assistant/conv-9"));
  });

  it("should read story files into the stories and name them to the assistant", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    const file = new File(["Feature: claims"], "claims.feature", { type: "text/plain" });
    Object.defineProperty(file, "text", { value: async () => "Feature: claims" });
    fireEvent.change(screen.getByLabelText("Or add story files"), { target: { files: [file] } });

    await waitFor(() => expect((screen.getByLabelText("Stories (.feature or Markdown)") as HTMLTextAreaElement).value).toBe("Feature: claims"));
    fireEvent.click(screen.getByRole("button", { name: "Generate scenarios" }));
    await waitFor(() => expect(a.generate).toHaveBeenCalledWith(expect.objectContaining({ sources: ["claims.feature"] })));
  });

  it("should skip a story file that cannot be read, say which, and keep what was typed meanwhile", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    const good = new File(["Feature: claims"], "claims.feature", { type: "text/plain" });
    Object.defineProperty(good, "text", { value: async () => "Feature: claims" });
    const bad = new File(["x"], "broken.feature", { type: "text/plain" });
    Object.defineProperty(bad, "text", { value: async () => Promise.reject(new Error("unreadable")) });
    fireEvent.change(screen.getByLabelText("Or add story files"), { target: { files: [bad, good] } });
    fireEvent.change(screen.getByLabelText("Jira epic keys"), { target: { value: "HDPI-5" } });

    await waitFor(() => expect((screen.getByLabelText("Stories (.feature or Markdown)") as HTMLTextAreaElement).value).toBe("Feature: claims"));
    expect((screen.getByLabelText("Jira epic keys") as HTMLInputElement).value).toBe("HDPI-5");
    expect((await screen.findByRole("alert")).textContent).toBe("Could not read broken.feature; it was left out.");
    expect(screen.getByText("From claims.feature")).toBeTruthy();
  });

  it("should say what is wrong, and send nothing, when a key is not a Jira key or nothing was given", async () => {
    const a = actions();
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.click(screen.getByRole("button", { name: "Generate scenarios" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Give at least one Jira epic key or some stories");

    fireEvent.change(screen.getByLabelText("Jira epic keys"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate scenarios" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("nope is not a Jira key; use keys such as HDPI-123"));
    expect(a.generate).not.toHaveBeenCalled();
  });

  it("should show the refusal and stay on the page when the generation is refused", async () => {
    const a = actions();
    a.generate.mockResolvedValueOnce({ ok: false, error: "Connect GitHub and Claude to start chatting" });
    render(<ScenariosView data={data()} actions={a} />);

    fireEvent.change(screen.getByLabelText("Jira epic keys"), { target: { value: "HDPI-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate scenarios" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Connect GitHub and Claude to start chatting");
    expect(push).not.toHaveBeenCalled();
  });

  it("should offer the project's links to choose from when it has more than one", async () => {
    const a = actions();
    const base = data();
    const link = base.project.links[0] as (typeof base.project.links)[number];
    render(
      <ScenariosView data={{ ...base, project: { ...base.project, links: [link, { ...link, id: "l9", label: "Round 2", revokedAt: null }] } }} actions={a} />
    );

    fireEvent.change(screen.getByLabelText("Jira epic keys"), { target: { value: "HDPI-1" } });
    fireEvent.change(screen.getByLabelText("Link to write them for"), { target: { value: "Round 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate scenarios" }));

    await waitFor(() => expect(a.generate).toHaveBeenCalledWith(expect.objectContaining({ linkLabel: "Round 2" })));
  });

  it("should list past generations with a link to each conversation, and offer none on an archived project", () => {
    const generations = [
      {
        id: "g1",
        authorName: "Alice",
        own: true,
        conversationId: "c1",
        title: "Write scenarios: Claims",
        inputs: { jiraKeys: ["HDPI-10"], sources: ["a.feature"], linkLabel: null },
        createdAt: "2026-11-30T10:00:00Z"
      },
      {
        id: "g2",
        authorName: "Alice",
        own: true,
        conversationId: "c2",
        title: null,
        inputs: { jiraKeys: [], sources: [], linkLabel: null },
        createdAt: "2026-11-29T10:00:00Z"
      },
      {
        id: "g3",
        authorName: "Bob",
        own: false,
        conversationId: null,
        title: null,
        inputs: { jiraKeys: ["HDPI-30"], sources: [], linkLabel: null },
        createdAt: "2026-11-28T10:00:00Z"
      }
    ];
    const { unmount } = render(<ScenariosView data={{ ...data(), generations }} actions={actions()} />);

    expect(screen.getByRole("link", { name: "Write scenarios: Claims" }).getAttribute("href")).toBe("/assistant/c1");
    expect(screen.getByText("HDPI-10 · a.feature")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Untitled conversation" }).getAttribute("href")).toBe("/assistant/c2");
    expect(screen.getByText("Started by Bob")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /conversation|Write scenarios/ })).toHaveLength(2);
    unmount();

    render(<ScenariosView data={{ ...data(true), generations }} actions={actions()} />);
    expect(screen.queryByRole("button", { name: "Generate scenarios" })).toBeNull();
    expect(screen.getByRole("link", { name: "Write scenarios: Claims" })).toBeTruthy();
  });
});

/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    generate: vi.fn().mockResolvedValue({ ok: true, id: "conv-9" })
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

    expect(screen.getByRole("heading", { name: /Make a claim/ }).textContent).toContain("HDPI-1");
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

    expect(screen.getByText(/No scenarios yet/)).toBeTruthy();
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
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Renamed" } });
    fireEvent.change(screen.getByLabelText("Story"), { target: { value: "New story" } });
    fireEvent.change(screen.getByLabelText("Background"), { target: { value: "Given x" } });
    fireEvent.change(screen.getByLabelText("Recipe (JSON)"), { target: { value: "{}" } });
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

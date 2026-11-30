/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { type ScenarioActions, ScenariosView } from "@/components/feedback/dev/ScenariosView";
import type { ScenarioView } from "@/feedback/scenario-store";
import { pageData } from "./feedback-fixtures";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  refresh.mockReset();
});

type Mocked = { [K in keyof ScenarioActions]: ScenarioActions[K] & Mock };

function actions(): Mocked {
  return {
    import: vi.fn().mockResolvedValue({ ok: true, groups: 1, scenarios: 2 }),
    update: vi.fn().mockResolvedValue({ ok: true }),
    remove: vi.fn().mockResolvedValue({ ok: true }),
    move: vi.fn().mockResolvedValue({ ok: true })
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

function data(archived = false, withGroups = true) {
  const base = pageData();
  return {
    project: { ...base.project, archivedAt: archived ? "2026-01-01T00:00:00Z" : null },
    groups: withGroups
      ? [{ id: "g1", title: "Make a claim", jiraKey: "HDPI-1", position: 0, scenarios: [scenario("s1", "First"), scenario("s2", "Second")] }]
      : []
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
    fireEvent.change(screen.getByLabelText("Start path"), { target: { value: "/other" } });
    fireEvent.change(screen.getByLabelText("Recipe (JSON)"), { target: { value: "{}" } });
    fireEvent.click(screen.getByRole("button", { name: "Save scenario" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(a.update).toHaveBeenCalledWith({
      scenarioId: "s1",
      patch: { title: "Renamed", story: "New story", background: "Given x", startPath: "/other", recipe: "{}" }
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
});

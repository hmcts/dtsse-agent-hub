/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScenarioNav } from "@/components/feedback/ScenarioNav";
import { ScenarioPanel } from "@/components/feedback/ScenarioPanel";
import type { ScenarioRunState } from "@/components/feedback/useScenarioRun";
import type { ReviewerScenario, ReviewerScenarioGroup } from "@/feedback/reviewer-run-store";

afterEach(cleanup);

const START: ReviewerScenario = {
  id: "s1",
  title: "Start a claim",
  jiraKey: "HDPI-1",
  story: "As a **landlord** I want to start a claim.",
  background: "Given the landlord is signed in",
  acceptanceCriteria: [{ title: "AC1: the first page", gherkin: "Given I am on the start page\nWhen I continue\nThen I see the address page" }],
  hasSetUp: true,
  hasDemo: false,
  demo: null
};
const ADD: ReviewerScenario = {
  id: "s2",
  title: "Add a defendant",
  jiraKey: null,
  story: "Story",
  background: "",
  acceptanceCriteria: [],
  hasSetUp: true,
  hasDemo: false,
  demo: null
};
const GROUPS: ReviewerScenarioGroup[] = [
  { id: "g1", title: "Make a claim", jiraKey: "HDPI-100", scenarios: [START, ADD] },
  { id: "g2", title: "Other", jiraKey: null, scenarios: [{ ...ADD, id: "s3", title: "Elsewhere" }] }
];

describe("ScenarioNav", () => {
  it("should list each group as a disclosure with its stories as buttons", () => {
    render(<ScenarioNav groups={GROUPS} activeId={null} onChoose={vi.fn()} />);

    const nav = screen.getByRole("navigation", { name: "Scenarios" });
    expect(within(nav).getAllByRole("group")).toHaveLength(2);
    expect(within(nav).getByText("Make a claim")).toBeTruthy();
    expect(within(nav).getAllByText("HDPI-100")).toHaveLength(1);
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.textContent)
    ).toEqual(["Start a claimHDPI-1", "Add a defendant", "Elsewhere"]);
  });

  it("should mark the scenario being worked through", () => {
    render(<ScenarioNav groups={GROUPS} activeId="s2" onChoose={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Add a defendant" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: /Start a claim/ }).getAttribute("aria-current")).toBeNull();
  });

  it("should hand the chosen scenario on", () => {
    const onChoose = vi.fn();
    render(<ScenarioNav groups={GROUPS} activeId={null} onChoose={onChoose} />);

    fireEvent.click(screen.getByRole("button", { name: "Add a defendant" }));

    expect(onChoose).toHaveBeenCalledExactlyOnceWith(ADD);
  });
});

describe("ScenarioPanel", () => {
  const idle: ScenarioRunState = { phase: "idle" };

  it("should show the story, background and each acceptance criterion's Gherkin as it was written", () => {
    render(<ScenarioPanel scenario={START} state={idle} onStart={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole("heading", { name: /Start a claim/ })).toBeTruthy();
    expect(screen.getByText("landlord").tagName).toBe("STRONG");
    expect(screen.getByText("Given the landlord is signed in")).toBeTruthy();
    const gherkin = screen.getByText(/Given I am on the start page/);
    expect(gherkin.tagName).toBe("PRE");
    expect(gherkin.textContent).toBe("Given I am on the start page\nWhen I continue\nThen I see the address page");
    expect(screen.getByRole("heading", { name: "AC1: the first page" })).toBeTruthy();
  });

  it("should leave out the background and criteria a scenario has none of", () => {
    render(<ScenarioPanel scenario={ADD} state={idle} onStart={vi.fn()} onClose={vi.fn()} />);

    expect(screen.queryByRole("heading", { name: "Background" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Acceptance criteria" })).toBeNull();
  });

  it("should start the scenario from its Start button", () => {
    const onStart = vi.fn();
    render(<ScenarioPanel scenario={START} state={idle} onStart={onStart} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    expect(onStart).toHaveBeenCalledOnce();
  });

  it("should list the steps as they begin in a live region, with Start held while it runs", () => {
    render(
      <ScenarioPanel
        scenario={START}
        state={{ phase: "running", scenario: START, steps: ["Sign in", "Open a case"], stepCount: 4 }}
        onStart={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const steps = screen.getByText("Sign in").closest("[aria-live]");
    expect(steps?.getAttribute("aria-live")).toBe("polite");
    expect(
      within(steps as HTMLElement)
        .getAllByRole("listitem")
        .map((item) => item.textContent)
    ).toEqual(["Sign in", "Open a case"]);
    expect(screen.getByText(/2 of 4 steps/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Setting up…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("should not count steps before the run says how many there are", () => {
    render(<ScenarioPanel scenario={START} state={{ phase: "running", scenario: START, steps: [], stepCount: 0 }} onStart={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText("Setting up the prototype…")).toBeTruthy();
  });

  it("should say why a run failed and offer to try again", () => {
    const onStart = vi.fn();
    render(
      <ScenarioPanel scenario={START} state={{ phase: "failed", scenario: START, error: "Click Continue: timed out" }} onStart={onStart} onClose={vi.fn()} />
    );

    expect(screen.getByRole("alert").textContent).toBe("Click Continue: timed out");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("should show a run of another scenario as no run of this one", () => {
    render(<ScenarioPanel scenario={ADD} state={{ phase: "failed", scenario: START, error: "Nope" }} onStart={vi.fn()} onClose={vi.fn()} />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  });

  it("should close from its button and on Escape", () => {
    const onClose = vi.fn();
    render(<ScenarioPanel scenario={START} state={idle} onStart={vi.fn()} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(screen.getByRole("region"), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("region"), { key: "a" });

    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("should take focus on opening and give it back to where it came from on closing", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();

    const { unmount } = render(<ScenarioPanel scenario={START} state={idle} onStart={vi.fn()} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Start a claim/ }));
    unmount();

    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("should leave focus alone when the place it came from has gone", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { unmount } = render(<ScenarioPanel scenario={START} state={idle} onStart={vi.fn()} onClose={vi.fn()} />);
    opener.remove();

    expect(() => unmount()).not.toThrow();
  });
});

describe("ScenarioPanel with a demo script", () => {
  const DEMO = { sections: [{ steps: [{ say: "I start on the statement page." }] }] };
  const PRESENTED: ReviewerScenario = { ...START, hasDemo: true, demo: DEMO };
  const idle: ScenarioRunState = { phase: "idle" };

  it("should offer Demo beside Start only when the scenario has a demo, and begin it from there", () => {
    const onDemo = vi.fn();
    const onStart = vi.fn();
    const { rerender } = render(<ScenarioPanel scenario={START} state={idle} onStart={onStart} onDemo={onDemo} onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Demo" })).toBeNull();

    rerender(<ScenarioPanel scenario={PRESENTED} state={idle} onStart={onStart} onDemo={onDemo} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Demo" }));

    expect(onDemo).toHaveBeenCalledOnce();
    expect(onStart).not.toHaveBeenCalled();
    expect(screen.getByText("Demo also opens the presenter’s script in a tab of its own, so you can share just this one.")).toBeTruthy();
  });

  it("should show Setting up… on Demo, and hold both buttons, while a run Demo began is set up", () => {
    render(
      <ScenarioPanel
        scenario={PRESENTED}
        state={{ phase: "running", scenario: PRESENTED, steps: ["Sign in"], stepCount: 2 }}
        demoRun
        onStart={vi.fn()}
        onDemo={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect((screen.getByRole("button", { name: "Setting up…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("should offer Try again on Demo when a run Demo began failed, and on Start when Start began it", () => {
    const failed: ScenarioRunState = { phase: "failed", scenario: PRESENTED, error: "Sign in: timed out" };
    const onDemo = vi.fn();
    const { rerender } = render(<ScenarioPanel scenario={PRESENTED} state={failed} demoRun onStart={vi.fn()} onDemo={onDemo} onClose={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onDemo).toHaveBeenCalledOnce();

    rerender(<ScenarioPanel scenario={PRESENTED} state={failed} onStart={vi.fn()} onDemo={onDemo} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Demo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("should hold Demo, as Start is held, for a story with no set-up", () => {
    render(<ScenarioPanel scenario={{ ...PRESENTED, hasSetUp: false }} state={idle} onStart={vi.fn()} onDemo={vi.fn()} onClose={vi.fn()} />);

    const demo = screen.getByRole("button", { name: "Demo" }) as HTMLButtonElement;
    expect(demo.disabled).toBe(true);
    expect(demo.getAttribute("aria-describedby")).toBe("scenario-no-set-up");
  });
});

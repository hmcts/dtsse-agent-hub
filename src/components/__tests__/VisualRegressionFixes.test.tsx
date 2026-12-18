/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { type FixActions, RunFixesSection } from "@/components/visual-regression/RunFixes";
import type { FixTargetView, RunFixes } from "@/visual-regression/fix-store";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() })
}));

const BOB = { oid: "b1", name: "Bob Builder", email: null };

function target(overrides: Partial<FixTargetView> = {}): FixTargetView {
  return {
    id: "CIVIL_DAILY_CAUSE_LIST",
    kind: "list-type",
    label: "CIVIL_DAILY_CAUSE_LIST",
    slug: "civil-daily-cause-list",
    paths: { pip: "/civil", cath: "/civil-daily-cause-list" },
    locales: ["en"],
    findings: [
      { id: "f-0000000001", area: "lists", category: "text", change: "extra", detail: "Only CaTH", pages: ["civil en", "civil cy", "civil en (mobile)", "civil cy (mobile)"] },
      { id: "f-0000000002", area: "lists", category: "accessibility", change: "violation", detail: "Images must have alternate text", wcag: "1.1.1", pages: ["civil en"] }
    ],
    fix: null,
    openPull: null,
    canAsk: true,
    ...overrides
  };
}

function fixes(overrides: Partial<RunFixes> = {}): RunFixes {
  return { setUp: true, problem: null, targets: [target()], ...overrides };
}

function actions(): { requestFix: FixActions["requestFix"] & Mock } {
  return { requestFix: vi.fn().mockResolvedValue({ ok: true, fix: {} }) };
}

afterEach(() => {
  cleanup();
  refresh.mockReset();
  vi.useRealTimers();
});

describe("RunFixesSection", () => {
  it("should list a target's findings, every one ticked, with the pages they are on", () => {
    // Act
    render(<RunFixesSection verificationId="v1" runId="r1" fixes={fixes()} actions={actions()} />);

    // Assert
    expect(screen.getByRole("heading", { name: "Draft pull requests" })).toBeTruthy();
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => box.checked)).toEqual([true, true, true]);
    expect(screen.getByText("civil en, civil cy, civil en (mobile) and 1 more")).toBeTruthy();
    expect(screen.getByText("(WCAG 1.1.1)", { exact: false })).toBeTruthy();
  });

  it("should ask for every finding as none when all are ticked, and refresh once the fix is started", async () => {
    // Arrange
    const act$ = actions();
    render(<RunFixesSection verificationId="v1" runId="r1" fixes={fixes()} actions={act$} />);

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft pull request" }));
    });

    // Assert
    expect(act$.requestFix).toHaveBeenCalledWith({ verificationId: "v1", runId: "r1", fix: { target: "CIVIL_DAILY_CAUSE_LIST", finding_ids: [] } });
    expect(refresh).toHaveBeenCalled();
  });

  it("should ask for only the ticked findings, and need at least one", async () => {
    // Arrange
    const act$ = actions();
    render(<RunFixesSection verificationId="v1" runId="r1" fixes={fixes()} actions={act$} />);
    const button = screen.getByRole("button", { name: "Create draft pull request" }) as HTMLButtonElement;

    // Act
    fireEvent.click(screen.getByLabelText("Select all"));
    const noneTicked = button.disabled;
    fireEvent.click(screen.getByLabelText("Fix accessibility violation: Images must have alternate text"));
    await act(async () => {
      fireEvent.click(button);
    });

    // Assert
    expect(noneTicked).toBe(true);
    expect(screen.getByText("1 of 2 ticked")).toBeTruthy();
    expect(act$.requestFix).toHaveBeenCalledWith({ verificationId: "v1", runId: "r1", fix: { target: "CIVIL_DAILY_CAUSE_LIST", finding_ids: ["f-0000000002"] } });
  });

  it("should say why a fix could not be started", async () => {
    // Arrange
    const act$ = actions();
    act$.requestFix.mockResolvedValue({ ok: false, error: "#7 already fixes CIVIL_DAILY_CAUSE_LIST: merge or close it first" });
    render(<RunFixesSection verificationId="v1" runId="r1" fixes={fixes()} actions={act$} />);

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create draft pull request" }));
    });

    // Assert
    expect(screen.getByRole("alert").textContent).toBe("#7 already fixes CIVIL_DAILY_CAUSE_LIST: merge or close it first");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("should show a fix's pull request and who asked for it, with no button to ask again", () => {
    // Arrange
    const fix = {
      state: "pr" as const,
      findingIds: ["f-0000000001"],
      requestedBy: BOB,
      requestedAt: "2026-12-18T10:00:00.000Z",
      workflowUrl: "https://github.com/run/1",
      pr: { number: 12, url: "https://github.com/pull/12" }
    };

    // Act
    render(<RunFixesSection verificationId="v1" runId="r1" fixes={fixes({ targets: [target({ fix, canAsk: false })] })} actions={actions()} />);

    // Assert
    expect(screen.getByText("Draft pull request open")).toBeTruthy();
    expect(screen.getByText(/Bob Builder asked for a fix of 1 of the 2 differences/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open #12" }).getAttribute("href")).toBe("https://github.com/pull/12");
    expect(screen.queryByRole("button", { name: "Create draft pull request" })).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
  });

  it("should point to another fix that already covers a target", () => {
    // Act
    render(
      <RunFixesSection
        verificationId="v1"
        runId="r1"
        fixes={fixes({ targets: [target({ canAsk: false, openPull: { number: 7, url: "https://github.com/pull/7" } })] })}
        actions={actions()}
      />
    );

    // Assert
    expect(screen.getByRole("link", { name: "#7" }).getAttribute("href")).toBe("https://github.com/pull/7");
  });

  it("should say when fixes are not set up, and what went wrong reading GitHub", () => {
    // Act
    render(<RunFixesSection verificationId="v1" runId="r1" fixes={fixes({ setUp: false, problem: "GitHub could not be read" })} actions={actions()} />);

    // Assert
    const notes = screen.getAllByRole("note").map((note) => note.textContent);
    expect(notes).toEqual(["Fixes are not set up on this deployment: it has no GitHub App for cath-service.", "GitHub could not be read"]);
  });

  it("should read GitHub again every 30 seconds while a fix is going, and stop once none is", () => {
    // Arrange
    vi.useFakeTimers();
    const running = { state: "running" as const, findingIds: [], requestedBy: BOB, requestedAt: "2026-12-18T10:00:00.000Z", workflowUrl: null, pr: null };
    const { rerender } = render(
      <RunFixesSection verificationId="v1" runId="r1" fixes={fixes({ targets: [target({ fix: running, canAsk: false })] })} actions={actions()} />
    );

    // Act
    vi.advanceTimersByTime(30_000);
    const whileGoing = refresh.mock.calls.length;
    rerender(
      <RunFixesSection
        verificationId="v1"
        runId="r1"
        fixes={fixes({ targets: [target({ fix: { ...running, state: "no-fix" }, canAsk: true })] })}
        actions={actions()}
      />
    );
    vi.advanceTimersByTime(60_000);

    // Assert
    expect(whileGoing).toBe(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole("group")).getByText("Nothing to fix")).toBeTruthy();
  });
});

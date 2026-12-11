/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { runBadge } from "@/components/visual-regression/look";
import { type RunActions, RunPage, RunsTab } from "@/components/visual-regression/Runs";
import type { RunSummary, RunView } from "@/visual-regression/run-store";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push })
}));

const OLIVE = { oid: "o1", name: "Olive Owner", email: null };
const V = "v1";

function run(overrides: Partial<RunView> = {}): RunView {
  return {
    id: "r1",
    kind: "baseline",
    status: "passed",
    startedBy: OLIVE,
    referenceUrl: "https://pip-frontend.staging.platform.hmcts.net",
    targetUrl: "https://cath.aat.platform.hmcts.net",
    scope: "all",
    scopeValue: null,
    baselineRunId: null,
    currentBaseline: false,
    progress: null,
    hasReport: false,
    error: null,
    cancelRequested: false,
    cancellable: false,
    createdAt: "2026-12-03T09:00:00.000Z",
    startedAt: "2026-12-03T09:01:00.000Z",
    endedAt: "2026-12-03T09:13:00.000Z",
    expiresAt: null,
    logTail: "",
    summary: {},
    ...overrides
  };
}

function runActions(): { [K in keyof RunActions]: RunActions[K] & Mock } {
  return { startRun: vi.fn(), cancelRun: vi.fn() };
}

afterEach(() => {
  cleanup();
  refresh.mockReset();
  push.mockReset();
});

describe("runBadge", () => {
  it("should colour a run by how it is going or how it ended", () => {
    expect(["passed", "differs", "failed", "timed-out", "interrupted", "queued", "running", "cancelled"].map(runBadge)).toEqual([
      "passed",
      "differs",
      "failed",
      "failed",
      "failed",
      "open",
      "open",
      "neutral"
    ]);
  });
});

describe("the Runs tab", () => {
  it("should say what each run status means, closed until asked for, above the runs", () => {
    render(<RunsTab verificationId={V} scope="all" scopeValue={null} runs={[]} archived={false} actions={runActions()} />);

    const summary = screen.getByText("What a run's status means");
    const details = summary.closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.compareDocumentPosition(screen.getByText("No runs yet.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(summary);
    const meanings = within(details);
    expect(meanings.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Queued",
      "Running",
      "Passed",
      "Differences found",
      "Failed",
      "Cancelled",
      "Timed out",
      "Interrupted"
    ]);
    expect(meanings.getByText(/ran to the end and found pages, generated files or downloads that differ/)).toBeTruthy();
    expect(meanings.getByText(/could not finish/)).toBeTruthy();
  });

  function render_(runs: RunSummary[], actions = runActions()) {
    render(<RunsTab verificationId={V} scope="all" scopeValue={null} runs={runs} archived={false} actions={actions} />);
    return actions;
  }

  it("should offer a check only once there is a baseline to compare with", () => {
    // Act
    render_([run({ currentBaseline: false })]);

    // Assert
    expect((screen.getByRole("button", { name: "Run a check" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Record a baseline of the reference service before the first check.")).toBeTruthy();
  });

  it("should list each run with its status, who started it, how long it took, and its report", () => {
    // Act
    render_([run({ currentBaseline: true, hasReport: true }), run({ id: "r2", kind: "check", status: "running", endedAt: null, cancelRequested: true })]);

    // Assert
    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]!).getByRole("link", { name: "Baseline" }).getAttribute("href")).toBe("/assistant/visual-regression/v1/runs/r1");
    expect(within(rows[0]!).getByText("Current baseline")).toBeTruthy();
    expect(within(rows[0]!).getByText("12 min")).toBeTruthy();
    expect(
      within(rows[0]!)
        .getByRole("link", { name: /^Report/ })
        .getAttribute("href")
    ).toBe("/assistant/visual-regression/report/r1");
    expect(within(rows[1]!).getByText("Stopping")).toBeTruthy();
    expect(within(rows[0]!).getByText("Everything")).toBeTruthy();
  });

  it("should queue a check and open its page", async () => {
    // Arrange
    const actions = runActions();
    actions.startRun.mockResolvedValue({ ok: true, run: run({ id: "r9", kind: "check", status: "queued" }) });
    render_([run({ currentBaseline: true })], actions);

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run a check" }));
    });

    // Assert
    expect(actions.startRun).toHaveBeenCalledWith({ verificationId: V, run: { kind: "check" } });
    expect(push).toHaveBeenCalledWith("/assistant/visual-regression/v1/runs/r9");
  });

  it("should narrow the next check to the scope chosen for it, and record a baseline of the verification's own", async () => {
    // Arrange
    const actions = runActions();
    actions.startRun.mockResolvedValue({ ok: true, run: run({ id: "r9", kind: "check", status: "queued" }) });
    render(
      <RunsTab
        verificationId={V}
        scope="route"
        scopeValue="/summary-of-publications"
        runs={[run({ currentBaseline: true })]}
        archived={false}
        actions={actions}
      />
    );
    const choice = within(screen.getByRole("group", { name: "What the next check covers" }));
    const chosen = (choice.getByLabelText("One page") as HTMLInputElement).checked;

    // Act
    fireEvent.click(choice.getByLabelText("One list type"));
    fireEvent.change(screen.getByLabelText("List type"), { target: { value: " CIVIL_DAILY_CAUSE_LIST " } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run a check" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Record a baseline" }));
    });

    // Assert
    expect(chosen).toBe(true);
    expect(screen.getByText(/A check covers what the verification checks, page: \/summary-of-publications, unless/)).toBeTruthy();
    expect(actions.startRun.mock.calls.map(([input]) => input)).toEqual([
      { verificationId: V, run: { kind: "check", scope: "list-type", scope_value: "CIVIL_DAILY_CAUSE_LIST" } },
      { verificationId: V, run: { kind: "baseline" } }
    ]);
  });

  it("should send no scope for a check of the verification's own, and refuse a value in the wrong shape before sending it", async () => {
    // Arrange
    const actions = runActions();
    actions.startRun.mockResolvedValue({ ok: true, run: run({ id: "r9", kind: "check", status: "queued" }) });
    render(
      <RunsTab
        verificationId={V}
        scope="route"
        scopeValue="/summary-of-publications"
        runs={[run({ currentBaseline: true })]}
        archived={false}
        actions={actions}
      />
    );

    // Act
    fireEvent.change(screen.getByLabelText("Page"), { target: { value: "summary" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run a check" }));
    });
    const refused = screen.getByRole("alert").textContent;
    fireEvent.change(screen.getByLabelText("Page"), { target: { value: "/summary-of-publications" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run a check" }));
    });

    // Assert
    expect(refused).toMatch(/^Page is not in the shape a check takes/);
    expect(actions.startRun.mock.calls.map(([input]) => input)).toEqual([{ verificationId: V, run: { kind: "check" } }]);
  });

  it("should offer no narrower check before there is a baseline to compare with", () => {
    // Act
    render_([]);

    // Assert
    expect(screen.queryByText("Check something narrower")).toBeNull();
  });

  it("should say why a run could not be started", async () => {
    // Arrange
    const actions = runActions();
    actions.startRun.mockResolvedValue({ ok: false, error: "save a set-up first" });
    render_([], actions);

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Record a baseline" }));
    });

    // Assert
    expect(screen.getByRole("alert").textContent).toBe("save a set-up first");
  });

  it("should cancel a run the viewer may cancel, and show why when it is refused", async () => {
    // Arrange
    const actions = runActions();
    actions.cancelRun.mockResolvedValueOnce({ ok: true, run: run() }).mockResolvedValueOnce({ ok: false, error: "that run has ended" });
    render_([run({ status: "queued", cancellable: true, endedAt: null, startedAt: null })], actions);

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel baseline run" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel baseline run" }));
    });

    // Assert
    expect(actions.cancelRun).toHaveBeenCalledWith({ verificationId: V, runId: "r1" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe("that run has ended");
    const [row] = screen.getAllByRole("row").slice(1);
    expect(within(row as HTMLElement).getAllByRole("cell")[5]?.textContent).toBe("–");
  });

  it("should show the service each run captured and the baseline each check compared with", () => {
    // Act
    render_([
      run({ id: "c3", kind: "check", baselineRunId: null }),
      run({ id: "c2", kind: "check", baselineRunId: "old" }),
      run({ id: "c1", kind: "check", baselineRunId: "r1" }),
      run({ currentBaseline: true })
    ]);

    // Assert
    const cells = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("cell")
          .slice(2, 4)
          .map((cell) => cell.textContent)
      );
    expect(cells).toEqual([
      ["cath.aat.platform.hmcts.net", "Its baseline is gone"],
      ["cath.aat.platform.hmcts.net", "An earlier baseline"],
      ["cath.aat.platform.hmcts.net", expect.stringMatching(/^Baseline of 3 Dec/)],
      ["pip-frontend.staging.platform.hmcts.net", "–"]
    ]);
    expect(screen.getByRole("link", { name: /^Baseline of 3 Dec/ }).getAttribute("href")).toBe("/assistant/visual-regression/v1/runs/r1");
    expect(screen.getByRole("link", { name: "An earlier baseline" }).getAttribute("href")).toBe("/assistant/visual-regression/v1/runs/old");
  });

  it("should offer no runs on an archived verification", () => {
    render(<RunsTab verificationId={V} scope="all" scopeValue={null} runs={[]} archived actions={runActions()} />);

    expect(screen.queryByRole("button", { name: "Record a baseline" })).toBeNull();
  });
});

describe("a run's page", () => {
  it("should show a running run's phase and how far through it is", () => {
    render(
      <RunPage verificationId={V} run={run({ status: "running", endedAt: null, progress: { phase: "pages", done: 3, total: 9 } })} actions={runActions()} />
    );

    expect(screen.getByText("pages: 3 of 9")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "pages progress" }).getAttribute("value")).toBe("3");
  });

  it("should show how a check ended, its summary, what went wrong, its log and its report", () => {
    // Act
    render(
      <RunPage
        verificationId={V}
        run={run({
          kind: "check",
          status: "failed",
          baselineRunId: "r0",
          hasReport: true,
          error: "the target differs",
          logTail: "pages (3)\n",
          summary: { pages: { notCaptured: 0, differs: 1, match: 2, pairs: 3 }, journeys: null, files: { match: 1, files: 1, extra: "?" } },
          expiresAt: "2027-01-02T09:00:00.000Z"
        })}
        actions={runActions()}
      />
    );

    // Assert
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toBe("the target differs");
    expect(screen.getByText("3 pairs, 2 match, 1 differ, 0 not captured")).toBeTruthy();
    expect(screen.getByText("1 files, 1 match")).toBeTruthy();
    expect(screen.queryByText("Journeys")).toBeNull();
    expect(screen.getByRole("link", { name: "The baseline it was queued against" }).getAttribute("href")).toBe("/assistant/visual-regression/v1/runs/r0");
    expect(screen.getByRole("link", { name: /^Open the report/ }).getAttribute("href")).toBe("/assistant/visual-regression/report/r1");
    expect(screen.getByLabelText("The end of the run's log").textContent).toBe("pages (3)\n");
  });

  it("should show no summary for a run that reported none", () => {
    render(<RunPage verificationId={V} run={run({ summary: null })} actions={runActions()} />);

    expect(screen.queryByRole("heading", { name: "Summary" })).toBeNull();
  });
});

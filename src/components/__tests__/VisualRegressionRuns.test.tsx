/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { runBadge } from "@/components/visual-regression/look";
import { type RunActions, RunPage, RunsTab } from "@/components/visual-regression/Runs";
import { type SetupActions, SetupTab } from "@/components/visual-regression/SetupTab";
import type { RunSummary, RunView } from "@/visual-regression/run-store";
import type { SecretView, SetupView } from "@/visual-regression/setup-store";
import type { VaultChoice } from "@/visual-regression/vault-secrets";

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
    referenceUrl: "https://pip-frontend.test.platform.hmcts.net",
    targetUrl: "https://cath.aat.platform.hmcts.net",
    scope: "all",
    scopeValue: null,
    setupVersion: 2,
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

function setupView(): SetupView {
  return {
    version: 3,
    setup: { pages: [{ id: "home", reference: "/", target: "/" }], journeys: [], files: [], sign_ins: [] } as never,
    savedBy: OLIVE,
    savedAt: "2026-12-03T08:00:00.000Z"
  };
}

function runActions(): { [K in keyof RunActions]: RunActions[K] & Mock } {
  return { startRun: vi.fn(), cancelRun: vi.fn() };
}

const NO_VAULT: VaultChoice = { ok: true, offered: [] };

/** Secrets that each hold a pasted value. */
function named(...names: string[]): SecretView[] {
  return names.map((name) => ({ name, source: null }));
}

function setupActions(): { [K in keyof SetupActions]: SetupActions[K] & Mock } {
  return { saveSetup: vi.fn(), discardDraft: vi.fn(), setSecret: vi.fn(), setVaultSecret: vi.fn(), clearSecret: vi.fn(), draftSetup: vi.fn() };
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
    render(<RunsTab verificationId={V} scope="all" scopeValue={null} runs={[]} hasSetup archived={false} actions={runActions()} />);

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
    expect(meanings.getByText(/ran to the end and found pages, journeys or files that differ/)).toBeTruthy();
    expect(meanings.getByText(/could not finish/)).toBeTruthy();
  });

  function render_(runs: RunSummary[], actions = runActions(), hasSetup = true) {
    render(<RunsTab verificationId={V} scope="all" scopeValue={null} runs={runs} hasSetup={hasSetup} archived={false} actions={actions} />);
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
    expect(within(rows[0]!).getByText("Set-up version 2, Everything")).toBeTruthy();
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
    render(<RunsTab verificationId={V} scope="ticket" scopeValue="743" runs={[run({ currentBaseline: true })]} hasSetup archived={false} actions={actions} />);
    const choice = within(screen.getByRole("group", { name: "What the next check covers" }));
    const chosen = (choice.getByLabelText("One ticket's pages") as HTMLInputElement).checked;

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
    expect(screen.getByText(/A check covers what the verification checks, ticket: 743, unless/)).toBeTruthy();
    expect(actions.startRun.mock.calls.map(([input]) => input)).toEqual([
      { verificationId: V, run: { kind: "check", scope: "list-type", scope_value: "CIVIL_DAILY_CAUSE_LIST" } },
      { verificationId: V, run: { kind: "baseline" } }
    ]);
  });

  it("should send no scope for a check of the verification's own, and refuse a value in the wrong shape before sending it", async () => {
    // Arrange
    const actions = runActions();
    actions.startRun.mockResolvedValue({ ok: true, run: run({ id: "r9", kind: "check", status: "queued" }) });
    render(<RunsTab verificationId={V} scope="ticket" scopeValue="743" runs={[run({ currentBaseline: true })]} hasSetup archived={false} actions={actions} />);

    // Act
    fireEvent.change(screen.getByLabelText("Ticket"), { target: { value: "seven" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run a check" }));
    });
    const refused = screen.getByRole("alert").textContent;
    fireEvent.change(screen.getByLabelText("Ticket"), { target: { value: "743" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run a check" }));
    });

    // Assert
    expect(refused).toMatch(/^Ticket is not in the shape a check takes/);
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
      ["pip-frontend.test.platform.hmcts.net", "–"]
    ]);
    expect(screen.getByRole("link", { name: /^Baseline of 3 Dec/ }).getAttribute("href")).toBe("/assistant/visual-regression/v1/runs/r1");
    expect(screen.getByRole("link", { name: "An earlier baseline" }).getAttribute("href")).toBe("/assistant/visual-regression/v1/runs/old");
  });

  it("should offer no runs on an archived verification", () => {
    render(<RunsTab verificationId={V} scope="all" scopeValue={null} runs={[]} hasSetup archived actions={runActions()} />);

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

describe("the Set-up tab", () => {
  it("should tell the owner there is no set-up, and start the editor from a page pair", () => {
    render(<SetupTab verificationId={V} draft={null} setup={null} secrets={[]} vault={NO_VAULT} owner actions={setupActions()} />);

    expect(screen.getByText("There is no set-up yet. Save one before the first run.")).toBeTruthy();
    expect(JSON.parse((screen.getByLabelText("Set-up, as JSON") as HTMLTextAreaElement).value)).toEqual({
      pages: [{ id: "home", description: "The start page", reference: "/", target: "/" }]
    });
  });

  it("should show a member the set-up and its secrets' names, and no way to change them", () => {
    render(
      <SetupTab verificationId={V} draft={null} setup={setupView()} secrets={named("password")} vault={NO_VAULT} owner={false} actions={setupActions()} />
    );

    expect(screen.getByText(/^Version 3, saved by Olive Owner/).textContent).toContain("1 page pair, 0 journeys, 0 files, 0 sign-ins");
    expect(screen.getByText("password")).toBeTruthy();
    expect(screen.queryByLabelText("Set-up, as JSON")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
  });

  it("should save the set-up the owner wrote, and refuse text that is not JSON", async () => {
    // Arrange
    const actions = setupActions();
    actions.saveSetup
      .mockResolvedValueOnce({ ok: true, setup: { ...setupView(), version: 4 } })
      .mockResolvedValueOnce({ ok: false, error: "pages.0.id: required\nfiles: bad" });
    render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={[]} vault={NO_VAULT} owner actions={actions} />);
    const editor = screen.getByLabelText("Set-up, as JSON");

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save set-up" }));
    });
    const saved = screen.getByText("Saved as version 4.").textContent;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save set-up" }));
    });
    const refused = screen.getByRole("alert").textContent;
    fireEvent.change(editor, { target: { value: "{ not json" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save set-up" }));
    });

    // Assert
    expect(actions.saveSetup).toHaveBeenNthCalledWith(1, { verificationId: V, setup: setupView().setup, fromDraft: null });
    expect(saved).toBe("Saved as version 4.");
    expect(refused).toBe("pages.0.id: required\nfiles: bad");
    expect(screen.getByRole("alert").textContent).toMatch(/^The set-up is not JSON: /);
    expect(actions.saveSetup).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("should offer the Assistant's draft for review, and save it from the editor as the draft it came from", async () => {
    // Arrange
    const actions = setupActions();
    actions.saveSetup.mockResolvedValue({ ok: true, setup: { ...setupView(), version: 5 } });
    const draft = { setup: { pages: [{ id: "search", reference: "/search", target: "/search" }] }, savedAt: "2026-12-07T09:05:00.000Z", conversationId: "c-1" };
    render(<SetupTab verificationId={V} draft={draft} setup={setupView()} secrets={[]} vault={NO_VAULT} owner actions={actions} />);
    const panel = within(screen.getByRole("region", { name: "The Assistant's draft" }));
    const editor = screen.getByLabelText("Set-up, as JSON") as HTMLTextAreaElement;
    const before = editor.value;

    // Act
    fireEvent.click(panel.getByRole("button", { name: "Review the draft" }));
    const reviewing = editor.value;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save set-up" }));
    });

    // Assert
    expect(panel.getByText(/1 page pair, 0 journeys, 0 files, 0 sign-ins\. No run uses it until you save it\./)).toBeTruthy();
    expect(panel.getByRole("link", { name: "Open its conversation" }).getAttribute("href")).toBe("/assistant/c-1");
    expect(JSON.parse(before)).toEqual(setupView().setup);
    expect(JSON.parse(reviewing)).toEqual(draft.setup);
    expect(actions.saveSetup).toHaveBeenCalledWith({ verificationId: V, setup: draft.setup, fromDraft: draft.savedAt });
  });

  it("should discard the Assistant's draft, and show it to nobody but the owner", async () => {
    // Arrange
    const actions = setupActions();
    actions.discardDraft.mockResolvedValue({ ok: true });
    const draft = { setup: { pages: [] }, savedAt: "2026-12-07T09:05:00.000Z", conversationId: null };
    const { rerender } = render(<SetupTab verificationId={V} draft={draft} setup={setupView()} secrets={[]} vault={NO_VAULT} owner actions={actions} />);

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Discard the draft" }));
    });
    rerender(<SetupTab verificationId={V} draft={draft} setup={setupView()} secrets={[]} vault={NO_VAULT} owner={false} actions={actions} />);

    // Assert
    expect(actions.discardDraft).toHaveBeenCalledWith({ verificationId: V, savedAt: draft.savedAt });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "The Assistant's draft" })).toBeNull();
  });

  it("should save a secret and clear its fields, remove one, and say when either is refused", async () => {
    // Arrange
    const actions = setupActions();
    actions.setSecret
      .mockResolvedValueOnce({ ok: true, secrets: named("password", "token") })
      .mockResolvedValueOnce({ ok: false, error: "name: letters only" });
    actions.clearSecret.mockResolvedValue({ ok: true, secrets: [] });
    render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={named("token")} vault={NO_VAULT} owner actions={actions} />);
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    const value = screen.getByLabelText("Value") as HTMLInputElement;

    // Act
    fireEvent.change(name, { target: { value: " password " } });
    fireEvent.change(value, { target: { value: "hunter2" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
    });
    const savedName = name.value;
    const listed = screen.getAllByRole("listitem").map((item) => item.textContent);
    fireEvent.change(name, { target: { value: "bad name" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
    });
    const refused = screen.getByRole("alert").textContent;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove token" }));
    });

    // Assert
    expect(actions.setSecret).toHaveBeenNthCalledWith(1, { verificationId: V, name: "password", value: "hunter2" });
    expect(savedName).toBe("");
    expect(listed).toEqual(["passwordRemove", "tokenRemove"]);
    expect(refused).toBe("name: letters only");
    expect(actions.clearSecret).toHaveBeenCalledWith({ verificationId: V, name: "token" });
    expect(screen.getByText("Secret token removed.")).toBeTruthy();
    expect(screen.getByText("No secrets.")).toBeTruthy();
  });

  it("should start the Assistant's drafting with the owner's notes, open its conversation, and say why when it is refused", async () => {
    // Arrange
    const actions = setupActions();
    actions.draftSetup.mockResolvedValueOnce({ ok: false, error: "the CFT Workspace is off" }).mockResolvedValueOnce({ ok: true, id: "c9" });
    render(<SetupTab verificationId={V} draft={null} setup={null} secrets={[]} vault={NO_VAULT} owner actions={actions} />);
    fireEvent.click(screen.getByText("Ask the Assistant to draft it"));
    fireEvent.change(screen.getByLabelText("Notes for the Assistant (optional)"), { target: { value: "The civil lists" } });

    // Act
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start the conversation" }));
    });
    const refused = screen.getByRole("alert").textContent;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start the conversation" }));
    });

    // Assert
    expect(refused).toBe("the CFT Workspace is off");
    expect(actions.draftSetup).toHaveBeenCalledWith({ verificationId: V, notes: "The civil lists" });
    expect(push).toHaveBeenCalledWith("/assistant/c9");
  });

  it("should offer to improve a set-up there is, and offer a member no drafting", () => {
    render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={[]} vault={NO_VAULT} owner actions={setupActions()} />);
    expect(screen.getByText("Ask the Assistant to improve it")).toBeTruthy();
    cleanup();

    render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={[]} vault={NO_VAULT} owner={false} actions={setupActions()} />);
    expect(screen.queryByText(/Ask the Assistant/)).toBeNull();
  });

  it("should replace the text being edited when a new version arrives, as one the Assistant saved does", () => {
    // Arrange
    const { rerender } = render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={[]} vault={NO_VAULT} owner actions={setupActions()} />);
    fireEvent.change(screen.getByLabelText("Set-up, as JSON"), { target: { value: "{}" } });
    const next = { ...setupView(), version: 4, setup: { pages: [{ id: "lists", reference: "/a", target: "/b" }] } as never };

    // Act
    rerender(<SetupTab verificationId={V} draft={null} setup={next} secrets={[]} vault={NO_VAULT} owner actions={setupActions()} />);

    // Assert
    expect(JSON.parse((screen.getByLabelText("Set-up, as JSON") as HTMLTextAreaElement).value)).toEqual({
      pages: [{ id: "lists", reference: "/a", target: "/b" }]
    });
  });

  it("should save a secret that reads a Key Vault secret the hub offers, and say where each secret comes from", async () => {
    // Arrange
    const actions = setupActions();
    const ref = { vault: "cath-bootstrap-aat", secret: "cft-valid-test-account-password" };
    actions.setVaultSecret.mockResolvedValue({ ok: true, secrets: [{ name: "cft_password", source: ref }, ...named("token")] });
    const offered: VaultChoice = { ok: true, offered: [{ vault: "cath-bootstrap-aat", secret: "cft-valid-test-account" }, ref] };
    render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={named("token")} vault={offered} owner actions={actions} />);

    // Act
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "cft_password" } });
    fireEvent.click(screen.getByLabelText("A Key Vault secret this hub reads when a run starts"));
    const value = screen.queryByLabelText("Value");
    fireEvent.change(screen.getByLabelText("Key Vault secret"), { target: { value: "1" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
    });

    // Assert
    expect(value).toBeNull();
    expect(actions.setVaultSecret).toHaveBeenCalledWith({ verificationId: V, name: "cft_password", vault: ref.vault, secret: ref.secret });
    expect(actions.setSecret).not.toHaveBeenCalled();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "cft_passwordfrom Key Vault cath-bootstrap-aat/cft-valid-test-account-passwordRemove",
      "tokenRemove"
    ]);
  });

  it("should offer no Key Vault secrets when the hub has none, and say so when it cannot read its list", () => {
    // Act
    const { rerender } = render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={[]} vault={NO_VAULT} owner actions={setupActions()} />);
    const offered = screen.queryByLabelText("A Key Vault secret this hub reads when a run starts");
    rerender(
      <SetupTab
        verificationId={V}
        setup={setupView()}
        draft={null}
        secrets={[]}
        vault={{ ok: false, error: "VISUAL_REGRESSION_VAULT_SECRETS is not JSON" }}
        owner
        actions={setupActions()}
      />
    );

    // Assert
    expect(offered).toBeNull();
    expect(screen.getByText("Key Vault secrets are not available: VISUAL_REGRESSION_VAULT_SECRETS is not JSON")).toBeTruthy();
  });

  it("should list the refreshed page's secrets once they arrive", async () => {
    // Arrange
    const actions = setupActions();
    actions.setSecret.mockResolvedValue({ ok: true, secrets: named("password") });
    const { rerender } = render(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={[]} vault={NO_VAULT} owner actions={actions} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "password" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save secret" }));
    });

    // Act
    rerender(<SetupTab verificationId={V} draft={null} setup={setupView()} secrets={named("password", "token")} vault={NO_VAULT} owner actions={actions} />);

    // Assert
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["passwordRemove", "tokenRemove"]);
  });
});

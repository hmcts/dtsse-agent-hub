/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { projectTab } from "@/components/feedback/dev/look";
import { ProjectList } from "@/components/feedback/dev/ProjectList";
import { type ProjectActions, ProjectPage } from "@/components/feedback/dev/ProjectPage";
import { pageData, project, recordingRow, thread } from "./feedback-fixtures";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }), usePathname: () => "/assistant/feedback/p1" }));

const hubHandlers = new Map<string, (data: unknown) => void>();
vi.mock("@/components/live/HubStream", () => ({
  useHubEvent: (type: string, handler: (data: unknown) => void) => hubHandlers.set(type, handler),
  useEndSession: () => () => undefined
}));

vi.mock("@rrweb/replay", () => ({ Replayer: vi.fn() }));

type MockedActions = { [K in keyof ProjectActions]: ProjectActions[K] & Mock };

function actions(): MockedActions {
  return {
    addLink: vi.fn().mockResolvedValue({ ok: true, link: {} }),
    revokeLink: vi.fn().mockResolvedValue({ ok: true }),
    rotateLink: vi.fn().mockResolvedValue({ ok: true, link: {} }),
    renameLink: vi.fn().mockResolvedValue({ ok: true, link: {} }),
    setMembers: vi.fn().mockResolvedValue({ ok: true, members: [] }),
    updateSettings: vi.fn().mockResolvedValue({ ok: true, project: project() }),
    setSignInOrigins: vi.fn().mockResolvedValue({ ok: true, merged: 0, project: project({ signInOrigins: ["https://idam-sim.example.com"] }) }),
    archive: vi.fn().mockResolvedValue({ ok: true }),
    reply: vi.fn().mockResolvedValue({ ok: true, comment: {} }),
    setStatus: vi.fn().mockResolvedValue({ ok: true, thread: {} }),
    probe: vi.fn().mockResolvedValue({ ok: true, probe: { result: "pass", status: 200, reason: "it answered 200" } }),
    setTheme: vi.fn().mockResolvedValue({ ok: true, changed: 1 }),
    refine: vi.fn().mockResolvedValue({ ok: true, id: "conv-9" })
  } as unknown as MockedActions;
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 }))
  );
});

afterEach(() => {
  cleanup();
  refresh.mockReset();
  push.mockReset();
  hubHandlers.clear();
  vi.unstubAllGlobals();
});

function tabs(): string[] {
  return within(screen.getByRole("navigation", { name: "Project sections" }))
    .getAllByRole("link")
    .map((link) => link.textContent ?? "");
}

describe("projectTab", () => {
  it("should open the tab the address names, and the overview for anything else", () => {
    expect(projectTab("comments", false)).toBe("comments");
    expect(projectTab(["comments"], false)).toBe("overview");
    expect(projectTab("nonsense", true)).toBe("overview");
  });

  it("should open settings for the owner alone", () => {
    expect(projectTab("settings", true)).toBe("settings");
    expect(projectTab("settings", false)).toBe("overview");
  });
});

describe("ProjectPage", () => {
  it("should show the owner every tab, with the open one marked and each in the address", () => {
    render(<ProjectPage data={pageData()} tab="recordings" actions={actions()} origin="https://hub.example.com" />);

    expect(tabs()).toEqual(["Overview", "Comments", "Recordings", "People", "Settings", "Scenarios"]);
    expect(screen.getByRole("link", { name: "Recordings" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "People" }).getAttribute("href")).toBe("/assistant/feedback/p1?tab=people");
  });

  it("should not offer settings, or a way to change the links, to a member of the team", () => {
    render(<ProjectPage data={pageData({ project: project({ access: "member" }) })} tab="overview" actions={actions()} origin="https://hub.example.com" />);

    expect(tabs()).not.toContain("Settings");
    expect(screen.queryByRole("button", { name: /New share link/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy Share link for Round 1" })).toBeTruthy();
  });

  it("should not render settings for a member even when asked for them", () => {
    render(<ProjectPage data={pageData({ project: project({ access: "member" }) })} tab="settings" actions={actions()} origin="https://hub.example.com" />);

    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
  });

  it("should count the threads, recordings and reviewers on the overview, with the latest activity", () => {
    render(<ProjectPage data={pageData()} tab="overview" actions={actions()} origin="https://hub.example.com" />);

    const figures = Object.fromEntries(screen.getAllByRole("term").map((term) => [term.textContent, term.nextElementSibling?.textContent]));
    expect(figures).toEqual({ "Open comments": "1", Resolved: "1", "Not found on the page": "0", Recordings: "1", Reviewers: "2" });
    expect(screen.getByText(/recorded 3m 05s/)).toBeTruthy();
    expect((screen.getByLabelText("Share link for Round 1") as HTMLInputElement).value).toBe("https://hub.example.com/review/tok-one");
  });

  it("should say so when nothing has happened yet", () => {
    render(<ProjectPage data={pageData({ threads: [], recordings: [] })} tab="overview" actions={actions()} origin="https://hub.example.com" />);

    expect(screen.getByText(/Nothing yet/)).toBeTruthy();
  });

  it("should give a link a new token or turn it off for the owner, and refresh the page", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="overview" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "New share link for Round 1" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Turn off Round 1" })));

    expect(act$.rotateLink).toHaveBeenCalledWith({ projectId: "p1", linkId: "l1" });
    expect(act$.revokeLink).toHaveBeenCalledWith({ projectId: "p1", linkId: "l1" });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("should rename a link from an inline input, saving on Enter or Save", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="overview" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename Round 1" })));
    const input = screen.getByLabelText("Name of Round 1") as HTMLInputElement;
    expect(input.value).toBe("Round 1");
    fireEvent.change(input, { target: { value: "Round one" } });
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));

    expect(act$.renameLink).toHaveBeenCalledWith({ projectId: "p1", linkId: "l1", label: "Round one" });
    expect(screen.queryByLabelText("Name of Round 1")).toBeNull();
    expect(refresh).toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename Round 1" })));
    fireEvent.change(screen.getByLabelText("Name of Round 1"), { target: { value: "Round two" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    expect(act$.renameLink).toHaveBeenLastCalledWith({ projectId: "p1", linkId: "l1", label: "Round two" });
  });

  it("should leave a link's name alone when the rename is cancelled with Escape or Cancel", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="overview" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename Round 1" })));
    fireEvent.change(screen.getByLabelText("Name of Round 1"), { target: { value: "Other" } });
    fireEvent.keyDown(screen.getByLabelText("Name of Round 1"), { key: "Escape" });

    expect(screen.queryByLabelText("Name of Round 1")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename Round 1" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));

    expect(screen.queryByLabelText("Name of Round 1")).toBeNull();
    expect(act$.renameLink).not.toHaveBeenCalled();
  });

  it("should keep the input open and show the refusal beside it when a rename fails", async () => {
    const act$ = actions();
    act$.renameLink.mockResolvedValue({ ok: false, error: "another link is already called that" });
    render(<ProjectPage data={pageData()} tab="overview" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename Round 1" })));
    await act(async () => fireEvent.keyDown(screen.getByLabelText("Name of Round 1"), { key: "Enter" }));

    expect(screen.getByRole("alert").textContent).toBe("another link is already called that");
    expect(screen.getByLabelText("Name of Round 1")).toBeTruthy();
  });

  it("should close the rename input when the link is turned off or given a new share link", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="overview" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename Round 1" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Turn off Round 1" })));
    expect(screen.queryByLabelText("Name of Round 1")).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rename Round 1" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "New share link for Round 1" })));
    expect(screen.queryByLabelText("Name of Round 1")).toBeNull();
  });

  it("should say why a link could not be changed", async () => {
    const act$ = actions();
    act$.rotateLink.mockResolvedValue({ ok: false, error: "that link is turned off; add a new one instead" });
    render(<ProjectPage data={pageData()} tab="overview" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "New share link for Round 1" })));

    expect(screen.getByRole("alert").textContent).toBe("that link is turned off; add a new one instead");
  });

  it("should show a link that is turned off without its share address", () => {
    const links = [{ ...project().links[0]!, revokedAt: "2026-11-02T00:00:00.000Z" }];
    render(<ProjectPage data={pageData({ project: project({ links }) })} tab="overview" actions={actions()} origin="https://hub.example.com" />);

    expect(screen.getByText("turned off")).toBeTruthy();
    expect(screen.queryByLabelText("Share link for Round 1")).toBeNull();
  });

  it("should say an archived project's links have stopped, and offer no changes", () => {
    render(
      <ProjectPage
        data={pageData({ project: project({ archivedAt: "2026-11-12T00:00:00.000Z" }) })}
        tab="settings"
        actions={actions()}
        origin="https://hub.example.com"
      />
    );

    expect(screen.getByRole("note").textContent).toContain("archived");
    expect(screen.queryByRole("button", { name: "Archive project" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Turn off/ })).toBeNull();
  });

  it("should list recordings by when they started and how long they ran, with the reviewer, where and what they visited", () => {
    const recordings = [recordingRow("r1"), recordingRow("r2", { status: "recording", durationMs: null, pages: [], comments: 0 })];
    render(<ProjectPage data={pageData({ recordings })} tab="recordings" actions={actions()} origin="https://hub.example.com" />);

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]!.textContent).toContain("Recording · 11 Nov, 09:00 · 3m 05s");
    expect(
      within(rows[0]!)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href"))
    ).toEqual(["/assistant/feedback/p1/recordings/r1"]);
    expect(rows[0]!.textContent).toContain("Ben Reviewer");
    expect(rows[0]!.textContent).toContain("/start, /details");
    expect(within(rows[1]!).queryByRole("link")).toBeNull();
    expect(rows[1]!.textContent).toContain("Recording · 11 Nov, 09:00");
    expect(rows[1]!.textContent).toContain("still recording");
  });

  it("should give each playable recording a Play button that names whose recording it is", () => {
    render(<ProjectPage data={pageData({ recordings: [recordingRow("r1")] })} tab="recordings" actions={actions()} origin="https://hub.example.com" />);

    const play = screen.getByRole("link", { name: "Play Ben Reviewer's recording from 11 Nov, 09:00" });
    expect(play.getAttribute("href")).toBe("/assistant/feedback/p1/recordings/r1");
    expect(screen.queryByRole("link", { name: "Ben Reviewer" })).toBeNull();
  });

  it("should open a recording from the overview's activity with the same Play button, and not one still recording", () => {
    const recordings = [recordingRow("r1"), recordingRow("r2", { status: "recording", durationMs: null, startedAt: "2026-11-11T10:00:00.000Z" })];
    render(<ProjectPage data={pageData({ threads: [], recordings })} tab="overview" actions={actions()} origin="https://hub.example.com" />);

    const activity = screen.getByRole("heading", { name: "Recent activity" }).parentElement as HTMLElement;
    const plays = within(activity).getAllByRole("link", { name: /^Play / });
    expect(plays.map((link) => link.getAttribute("href"))).toEqual(["/assistant/feedback/p1/recordings/r1"]);
    expect(activity.textContent).toContain("started a recording");
  });

  it("should say when there are no recordings", () => {
    render(<ProjectPage data={pageData({ recordings: [] })} tab="recordings" actions={actions()} origin="https://hub.example.com" />);

    expect(screen.getByText(/No recordings yet/)).toBeTruthy();
  });

  it("should show the team and reviewers, and one reviewer's comments and recordings in order when chosen", () => {
    render(<ProjectPage data={pageData()} tab="people" actions={actions()} origin="https://hub.example.com" />);

    expect(screen.getByText("Olive Owner")).toBeTruthy();
    expect(screen.getAllByText("Mo Member").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Ben Reviewer/ }));

    const by = screen.getByRole("heading", { name: "By Ben Reviewer" }).parentElement as HTMLElement;
    expect(
      within(by)
        .getAllByRole("listitem")
        .map((item) => (item.textContent?.includes("Recording") ? "recording" : "thread"))
    ).toEqual(["thread", "recording"]);
    expect(
      within(by)
        .getByRole("link", { name: /^Play Ben Reviewer's recording/ })
        .getAttribute("href")
    ).toBe("/assistant/feedback/p1/recordings/r1");
    expect(within(by).getByText("Recording · 11 Nov, 09:00 · 3m 05s")).toBeTruthy();
  });

  it("should say when nobody has reviewed yet", () => {
    render(<ProjectPage data={pageData({ threads: [], recordings: [] })} tab="people" actions={actions()} origin="https://hub.example.com" />);

    expect(screen.getByText(/Nobody has commented or recorded yet/)).toBeTruthy();
  });

  it("should save the owner's change to the team", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="people" actions={act$} origin="https://hub.example.com" />);

    expect(screen.getByRole("button", { name: "Save team" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove Mo Member" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save team" })));

    expect(act$.setMembers).toHaveBeenCalledWith({ projectId: "p1", memberOids: [] });
    expect(screen.getByRole("status").textContent).toBe("The team is saved.");
  });

  it("should say why the team could not be saved", async () => {
    const act$ = actions();
    act$.setMembers.mockResolvedValue({ ok: false, error: "someone named has not used the hub yet, so cannot be added" });
    render(<ProjectPage data={pageData()} tab="people" actions={act$} origin="https://hub.example.com" />);

    fireEvent.click(screen.getByRole("button", { name: "Remove Mo Member" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save team" })));

    expect(screen.getByRole("alert").textContent).toBe("someone named has not used the hub yet, so cannot be added");
  });

  it("should save the owner's settings", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Renamed " } });
    fireEvent.click(screen.getByLabelText(/Hide what reviewers type/));
    fireEvent.change(screen.getByLabelText(/Keep comments/), { target: { value: "14" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save settings" })));

    expect(act$.updateSettings).toHaveBeenCalledWith({ projectId: "p1", settings: { name: "Renamed", mask_inputs: true, retention_days: 14 } });
    expect(screen.getByText("Settings saved.")).toBeTruthy();
  });

  it("should list the hub-wide sign-in services in the hint and the project's own in rows", () => {
    render(
      <ProjectPage
        data={pageData({ project: project({ signInOrigins: ["https://idam-sim.example.com"] }) })}
        tab="settings"
        actions={actions()}
        origin="https://hub.example.com"
      />
    );

    expect(screen.getByRole("heading", { name: "Allowed sign-in URLs" })).toBeTruthy();
    expect(screen.getByText(/Sign-in services, such as an IDAM simulator/).textContent).toContain("Always allowed: idam-web-public.aat.platform.hmcts.net.");
    expect((screen.getByLabelText("Sign-in URL 1") as HTMLInputElement).value).toBe("https://idam-sim.example.com");
  });

  it("should save the sign-in URLs the owner adds and removes, leaving out blank rows", async () => {
    const act$ = actions();
    render(
      <ProjectPage
        data={pageData({ project: project({ signInOrigins: ["https://old.example.com"] }) })}
        tab="settings"
        actions={act$}
        origin="https://hub.example.com"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove sign-in URL 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a sign-in URL" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a sign-in URL" }));
    fireEvent.change(screen.getByLabelText("Sign-in URL 1"), { target: { value: " https://idam-sim.example.com " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save sign-in URLs" })));

    expect(act$.setSignInOrigins).toHaveBeenCalledWith({ projectId: "p1", origins: ["https://idam-sim.example.com"] });
    expect(screen.getByText("Sign-in URLs saved.")).toBeTruthy();
  });

  it("should link a refusal to the row it names, counting the rows that were sent", async () => {
    const act$ = actions();
    act$.setSignInOrigins.mockResolvedValue({ ok: false, error: "sign_in_origins.1: must be https" });
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);

    fireEvent.click(screen.getByRole("button", { name: "Add a sign-in URL" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a sign-in URL" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a sign-in URL" }));
    fireEvent.change(screen.getByLabelText("Sign-in URL 1"), { target: { value: "https://ok.example.com" } });
    fireEvent.change(screen.getByLabelText("Sign-in URL 3"), { target: { value: "http://bad.example.com" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save sign-in URLs" })));

    const field = screen.getByLabelText("Sign-in URL 3");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(field.getAttribute("aria-describedby") as string)?.textContent).toBe("must be https");
    expect(screen.getByLabelText("Sign-in URL 1").getAttribute("aria-invalid")).toBe("false");
  });

  it("should show a schema refusal of a too-long entry against its row, and clear it when the row is edited", async () => {
    const act$ = actions();
    act$.setSignInOrigins.mockResolvedValue({ ok: false, error: "sign_in_origins.0: Too big: expected string to have <=2048 characters" });
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);

    fireEvent.click(screen.getByRole("button", { name: "Add a sign-in URL" }));
    fireEvent.change(screen.getByLabelText("Sign-in URL 1"), { target: { value: `https://${"a".repeat(2100)}.example.com` } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save sign-in URLs" })));

    const field = screen.getByLabelText("Sign-in URL 1");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(field.getAttribute("aria-describedby") as string)?.textContent).toContain("Too big");

    fireEvent.change(field, { target: { value: "https://ok.example.com" } });

    expect(screen.getByLabelText("Sign-in URL 1").getAttribute("aria-invalid")).toBe("false");
  });

  it("should say how many repeated URLs the save merged", async () => {
    const act$ = actions();
    act$.setSignInOrigins.mockResolvedValue({ ok: true, merged: 1, project: project({ signInOrigins: ["https://idam-sim.example.com"] }) });
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save sign-in URLs" })));

    expect(screen.getByText("Saved; 1 repeated URL merged.")).toBeTruthy();
  });

  it("should show a refusal that names no row as the section's error", async () => {
    const act$ = actions();
    act$.setSignInOrigins.mockResolvedValue({ ok: false, error: "only the project's owner can change it" });
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save sign-in URLs" })));

    expect(screen.getByRole("alert").textContent).toBe("only the project's owner can change it");
  });

  it("should add a link after checking it, and refuse one the hub will not allow", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);
    const form = screen.getByRole("heading", { name: "Add a link" }).parentElement as HTMLElement;

    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Add link" })));
    expect(within(form).getByRole("alert").textContent).toContain("Give the link a label");

    fireEvent.change(within(form).getByLabelText("Label"), { target: { value: "Round 2" } });
    fireEvent.change(within(form).getByLabelText("Prototype address"), { target: { value: "https://proto2.example.com" } });
    fireEvent.change(within(form).getByLabelText("Prototype version (optional)"), { target: { value: "v9" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Add link" })));
    expect(act$.addLink).toHaveBeenCalledWith({ projectId: "p1", link: { label: "Round 2", url: "https://proto2.example.com", prototype_version: "v9" } });
    expect(within(form).getByRole("status").textContent).toBe("Link added.");

    act$.probe.mockResolvedValue({ ok: true, probe: { result: "warn", status: 503, reason: "it answered 503, so check the address" } });
    fireEvent.change(within(form).getByLabelText("Label"), { target: { value: "Round 3" } });
    fireEvent.change(within(form).getByLabelText("Prototype address"), { target: { value: "https://proto3.example.com" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Add link" })));
    expect(within(form).getByRole("status").textContent).toContain("could not be confirmed");

    act$.probe.mockResolvedValue({ ok: true, probe: { result: "refused", reason: "the address must be on the public internet" } });
    fireEvent.change(within(form).getByLabelText("Label"), { target: { value: "Inside" } });
    fireEvent.change(within(form).getByLabelText("Prototype address"), { target: { value: "https://intranet.example.com" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Add link" })));
    expect(within(form).getByRole("alert").textContent).toContain("cannot be used");
    expect(act$.addLink).toHaveBeenCalledTimes(2);

    act$.probe.mockResolvedValue({ ok: true, probe: { result: "pass", status: 200, reason: "ok" } });
    act$.addLink.mockResolvedValue({ ok: false, error: "a project holds at most 20 links" });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Add link" })));
    expect(within(form).getByRole("alert").textContent).toBe("a project holds at most 20 links");
  });

  it("should add an http link only when the hub allows private targets", async () => {
    const act$ = actions();
    const { rerender } = render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);
    const form = () => screen.getByRole("heading", { name: "Add a link" }).parentElement as HTMLElement;
    fireEvent.change(within(form()).getByLabelText("Label"), { target: { value: "Local" } });
    fireEvent.change(within(form()).getByLabelText("Prototype address"), { target: { value: "http://localhost:4100/" } });
    await act(async () => fireEvent.click(within(form()).getByRole("button", { name: "Add link" })));
    expect(act$.probe).not.toHaveBeenCalled();

    rerender(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" allowHttp />);
    await act(async () => fireEvent.click(within(form()).getByRole("button", { name: "Add link" })));
    expect(act$.addLink).toHaveBeenCalledWith({ projectId: "p1", link: { label: "Local", url: "http://localhost:4100/" } });
  });

  it("should archive only once the owner confirms, and go back to the list", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);

    fireEvent.click(screen.getByRole("button", { name: "Archive project" }));
    const dialog = screen.getByRole("alertdialog", { name: "Archive Apply for a thing?" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(act$.archive).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Archive project" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Archive" })));

    expect(act$.archive).toHaveBeenCalledWith({ projectId: "p1" });
    expect(push).toHaveBeenCalledWith("/assistant/feedback");
  });

  it("should say why archiving was refused", async () => {
    const act$ = actions();
    act$.archive.mockResolvedValue({ ok: false, error: "only the project's owner can change it" });
    render(<ProjectPage data={pageData()} tab="settings" actions={act$} origin="https://hub.example.com" />);

    fireEvent.click(screen.getByRole("button", { name: "Archive project" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Archive" })));

    expect(push).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert").some((alert) => alert.textContent === "only the project's owner can change it")).toBe(true);
  });

  it("should reply to and resolve a thread on the comments tab, refreshing once each is saved", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData({ threads: [thread("t1")] })} tab="comments" actions={act$} origin="https://hub.example.com" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resolve" })));
    expect(act$.setStatus).toHaveBeenCalledWith({ projectId: "p1", threadId: "t1", status: "resolved" });
    expect(refresh).toHaveBeenCalledTimes(1);

    act$.setStatus.mockResolvedValue({ ok: false, error: "that project is archived" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Resolve" })));
    expect(screen.getByRole("alert").textContent).toBe("that project is archived");
  });

  it("should send a reply through the reply action", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData({ threads: [thread("t1")] })} tab="comments" actions={act$} origin="https://hub.example.com" />);

    fireEvent.change(screen.getByRole("combobox", { name: /Reply to/ }), { target: { value: "Thanks" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reply" })));

    expect(act$.reply).toHaveBeenCalledWith({ projectId: "p1", threadId: "t1", body: "Thanks" });
    act$.reply.mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.change(screen.getByRole("combobox", { name: /Reply to/ }), { target: { value: "Again" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reply" })));
    expect(screen.getByRole("alert").textContent).toContain("Check your connection");
  });
});

describe("ProjectList", () => {
  const row = {
    id: "p1",
    name: "Apply for a thing",
    owner: { oid: "olive", name: "Olive Owner", email: null },
    access: "owner" as const,
    archivedAt: null,
    createdAt: "2026-11-01T09:00:00.000Z",
    updatedAt: "2026-11-01T09:00:00.000Z",
    links: 2,
    openThreads: 5,
    recordings: 1,
    lastActivityAt: "2026-11-12T09:00:00.000Z"
  };

  it("should list each project with its counts and last activity", () => {
    render(<ProjectList projects={[row, { ...row, id: "p2", name: "Other", access: "member", archivedAt: "2026-11-12T00:00:00.000Z" }]} archived />);

    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]!).getByRole("link", { name: "Apply for a thing" }).getAttribute("href")).toBe("/assistant/feedback/p1");
    expect(rows[0]!.textContent).toContain("yours");
    expect(
      within(rows[0]!)
        .getAllByRole("cell")
        .map((cell) => cell.textContent)
        .slice(1, 4)
    ).toEqual(["2", "5", "1"]);
    expect(rows[1]!.textContent).toContain("Olive Owner's");
    expect(rows[1]!.textContent).toContain("archived");
    expect(screen.getByRole("link", { name: "Hide archived projects" }).getAttribute("href")).toBe("/assistant/feedback");
  });

  it("should send someone with no projects to the wizard", () => {
    render(<ProjectList projects={[]} archived={false} />);

    expect(screen.getByRole("link", { name: "Set up a feedback project" }).getAttribute("href")).toBe("/assistant/feedback/new");
    expect(screen.getByRole("link", { name: "Show archived projects" }).getAttribute("href")).toBe("/assistant/feedback?archived=1");
  });
});

describe("ProjectPage's themes and refining", () => {
  function chooseFirst(): void {
    fireEvent.click(screen.getByRole("button", { name: "All comments" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^Choose the comment/ }));
  }

  it("should set a theme through the theme action and refresh, or say why it was refused", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData({ threads: [thread("t1")] })} tab="comments" actions={act$} origin="https://hub.example.com" />);
    chooseFirst();
    fireEvent.change(screen.getByLabelText("Theme for the chosen comments"), { target: { value: "Fees" } });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Set theme" })));
    expect(act$.setTheme).toHaveBeenCalledWith({ projectId: "p1", threadIds: ["t1"], theme: "Fees" });
    expect(refresh).toHaveBeenCalledTimes(1);

    act$.setTheme.mockResolvedValue({ ok: false, error: "Keep the theme to 60 characters" });
    fireEvent.change(screen.getByLabelText("Theme for the chosen comments"), { target: { value: "Fees" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Set theme" })));
    expect(screen.getByRole("alert").textContent).toBe("Keep the theme to 60 characters");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("should go to the conversation refining starts, or say why it could not start", async () => {
    const act$ = actions();
    render(<ProjectPage data={pageData({ threads: [thread("t1")] })} tab="comments" actions={act$} origin="https://hub.example.com" />);
    chooseFirst();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refine comment by comment" })));
    expect(act$.refine).toHaveBeenCalledWith({ projectId: "p1", threadIds: ["t1"], mode: "each" });
    expect(push).toHaveBeenCalledWith("/assistant/conv-9");

    act$.refine.mockResolvedValue({ ok: false, error: "Connect GitHub and Claude to start chatting" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refine into one story" })));
    expect(screen.getByRole("alert").textContent).toBe("Connect GitHub and Claude to start chatting");
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("should offer no choosing on an archived project", () => {
    render(
      <ProjectPage
        data={pageData({ project: project({ archivedAt: "2026-11-12T09:00:00.000Z" }), threads: [thread("t1")] })}
        tab="comments"
        actions={actions()}
        origin="https://hub.example.com"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "All comments" }));
    expect(screen.queryByRole("checkbox", { name: /^Choose the comment/ })).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "@/agent-api/http";
import { MAX_BODY } from "@/messages/limits";

const store = {
  createProject: vi.fn(),
  addLink: vi.fn(),
  revokeLink: vi.fn(),
  rotateLink: vi.fn(),
  renameLink: vi.fn(),
  setMembers: vi.fn(),
  updateSettings: vi.fn(),
  setSignInOrigins: vi.fn(),
  ownedLinkOrigins: vi.fn(),
  archiveProject: vi.fn(),
  getProject: vi.fn()
};
const threads = { replyToThread: vi.fn(), patchThread: vi.fn(), listThreads: vi.fn() };
const refinements = { setThreadsTheme: vi.fn(), refinableThreads: vi.fn(), recordRefinement: vi.fn() };
const startConversation = vi.fn();
const deleteConversation = vi.fn();
const mentions = { markMentionsSeen: vi.fn() };
const generation = { recordGeneration: vi.fn() };
const runStore = { listScenarioSecretNames: vi.fn() };
const scenarioStore = {
  addScenarioGroup: vi.fn(),
  addScenarios: vi.fn(),
  refreshScenarios: vi.fn(),
  deleteScenario: vi.fn(),
  deleteScenarioGroup: vi.fn(),
  listScenarioGroups: vi.fn(),
  moveScenario: vi.fn(),
  moveScenarioGroup: vi.fn(),
  renameScenarioGroup: vi.fn(),
  replaceScenarios: vi.fn(),
  scenarioGroupDetails: vi.fn(),
  updateScenario: vi.fn()
};
const jiraLookup = vi.fn();
const probeTarget = vi.fn();
let enabled = true;
let resolves = true;

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/viewer/current", () => ({ requireViewer: async () => ({ oid: "alice-oid" }) }));
vi.mock("@/store/prisma", () => ({ prisma: {} }));
vi.mock("@/feedback/settings", () => ({ feedbackEnabled: () => enabled, feedbackSignInOrigins: () => ["https://idam-sim.example.com"] }));
vi.mock("@/feedback/store", () => store);
vi.mock("@/feedback/thread-store", () => threads);
vi.mock("@/feedback/mention-store", () => mentions);
vi.mock("@/feedback/scenario-generation-store", () => generation);
vi.mock("@/feedback/scenario-run-store", () => runStore);
vi.mock("@/feedback/refinement-store", () => refinements);
vi.mock("@/feedback/scenario-store", () => scenarioStore);
vi.mock("@/feedback/jira-lookup-store", () => ({ jiraLookupFor: () => jiraLookup }));
vi.mock("@/app/_actions/assistant", () => ({
  startConversation: (...args: unknown[]) => startConversation(...args),
  deleteConversation: (...args: unknown[]) => deleteConversation(...args)
}));
vi.mock("@/feedback/probe", () => ({ probeTarget: (...args: unknown[]) => probeTarget(...args) }));
vi.mock("@/feedback/targets", async (original) => ({
  ...(await original<typeof import("@/feedback/targets")>()),
  publicAddresses: async () => (resolves ? [{ address: "8.8.8.8", family: 4 }] : [])
}));

const actions = await import("./feedback.ts");

const LINK = { label: "Start", url: "https://proto.example.com/start" };

beforeEach(() => {
  enabled = true;
  resolves = true;
  for (const fn of [...Object.values(store), ...Object.values(threads), probeTarget]) {
    fn.mockReset();
  }
});

describe("createFeedbackProject", () => {
  it("should create the viewer's project from the wizard's snake_case body", async () => {
    store.createProject.mockResolvedValue({ id: "p1" });

    expect(await actions.createFeedbackProject({ name: " Research ", links: [LINK], member_oids: ["bob"], mask_inputs: true, retention_days: 30 })).toEqual({
      ok: true,
      project: { id: "p1" }
    });
    expect(store.createProject).toHaveBeenCalledWith({}, "alice-oid", {
      name: "Research",
      links: [{ label: "Start", targetUrl: LINK.url, prototypeVersion: null }],
      memberOids: ["bob"],
      maskInputs: true,
      retentionDays: 30
    });
  });

  it("should refuse a link that is not on the public internet, naming it, and save nothing", async () => {
    resolves = false;

    expect(await actions.createFeedbackProject({ name: "R", links: [LINK] })).toEqual({ ok: false, error: "links.0.url: must be on the public internet" });
    expect(await actions.createFeedbackProject({ name: "R", links: [{ label: "x", url: "https://localhost/" }] })).toEqual({
      ok: false,
      error: "links.0.url: must be on the public internet"
    });
    expect(store.createProject).not.toHaveBeenCalled();
  });

  it("should refuse a body the schema does not allow", async () => {
    expect(await actions.createFeedbackProject({ name: "R", links: [] })).toMatchObject({ ok: false });
  });

  it("should refuse everything while feedback is off", async () => {
    enabled = false;
    const off = { ok: false, error: "prototype feedback is not available on this deployment" };

    expect(await actions.createFeedbackProject({})).toEqual(off);
    expect(await actions.addFeedbackLink({ projectId: "p", link: LINK })).toEqual(off);
    expect(await actions.revokeFeedbackLink({ projectId: "p", linkId: "l" })).toEqual(off);
    expect(await actions.rotateFeedbackLink({ projectId: "p", linkId: "l" })).toEqual(off);
    expect(await actions.renameFeedbackLink({ projectId: "p", linkId: "l", label: "x" })).toEqual(off);
    expect(await actions.setFeedbackMembers({ projectId: "p", memberOids: [] })).toEqual(off);
    expect(await actions.updateFeedbackSettings({ projectId: "p", settings: {} })).toEqual(off);
    expect(await actions.archiveFeedbackProject({ projectId: "p" })).toEqual(off);
    expect(await actions.replyToFeedbackThread({ projectId: "p", threadId: "t", body: "x" })).toEqual(off);
    expect(await actions.setFeedbackThreadStatus({ projectId: "p", threadId: "t", status: "open" })).toEqual(off);
    expect(await actions.probeFeedbackLink({ url: "https://x.example.com" })).toEqual(off);
  });
});

describe("the owner's changes", () => {
  it("should pass each change to the store as the viewer", async () => {
    store.addLink.mockResolvedValue({ id: "l2" });
    store.rotateLink.mockResolvedValue({ id: "l1" });
    store.setMembers.mockResolvedValue([]);
    store.updateSettings.mockResolvedValue({ id: "p" });

    expect(await actions.addFeedbackLink({ projectId: "p", link: { ...LINK, prototype_version: "v2" } })).toEqual({ ok: true, link: { id: "l2" } });
    expect(store.addLink).toHaveBeenCalledWith({}, "alice-oid", "p", { label: "Start", targetUrl: LINK.url, prototypeVersion: "v2" });
    expect(await actions.revokeFeedbackLink({ projectId: "p", linkId: "l1" })).toEqual({ ok: true });
    expect(store.revokeLink).toHaveBeenCalledWith({}, "alice-oid", "p", "l1");
    expect(await actions.rotateFeedbackLink({ projectId: "p", linkId: "l1" })).toEqual({ ok: true, link: { id: "l1" } });
    expect(await actions.setFeedbackMembers({ projectId: "p", memberOids: ["bob"] })).toEqual({ ok: true, members: [] });
    expect(store.setMembers).toHaveBeenCalledWith({}, "alice-oid", "p", ["bob"]);
    expect(await actions.updateFeedbackSettings({ projectId: "p", settings: { retention_days: 7 } })).toEqual({ ok: true, project: { id: "p" } });
    expect(store.updateSettings).toHaveBeenCalledWith({}, "alice-oid", "p", { name: undefined, maskInputs: undefined, retentionDays: 7 });
    expect(await actions.archiveFeedbackProject({ projectId: "p" })).toEqual({ ok: true });
  });

  it("should rename a link as the viewer with the label trimmed", async () => {
    store.renameLink.mockResolvedValue({ id: "l1", label: "Round 1" });

    expect(await actions.renameFeedbackLink({ projectId: "p", linkId: "l1", label: "  Round 1 " })).toEqual({ ok: true, link: { id: "l1", label: "Round 1" } });
    expect(store.renameLink).toHaveBeenCalledWith({}, "alice-oid", "p", "l1", "Round 1");
  });

  it("should refuse a blank or over-long link label without asking the store", async () => {
    const blank = await actions.renameFeedbackLink({ projectId: "p", linkId: "l1", label: "   " });
    const long = await actions.renameFeedbackLink({ projectId: "p", linkId: "l1", label: "x".repeat(500) });

    expect(blank.ok).toBe(false);
    expect(long.ok).toBe(false);
    expect(store.renameLink).not.toHaveBeenCalled();
  });

  it("should show the store's refusal of a rename, such as a member who is not the owner or a duplicate label", async () => {
    store.renameLink.mockRejectedValueOnce(new HttpError(403, "only the project's owner can change it"));
    store.renameLink.mockRejectedValueOnce(new HttpError(409, "another link is already called that"));

    expect(await actions.renameFeedbackLink({ projectId: "p", linkId: "l1", label: "A" })).toEqual({
      ok: false,
      error: "only the project's owner can change it"
    });
    expect(await actions.renameFeedbackLink({ projectId: "p", linkId: "l1", label: "B" })).toEqual({ ok: false, error: "another link is already called that" });
  });

  it("should show the store's refusal, such as a member who is not the owner", async () => {
    store.archiveProject.mockRejectedValue(new HttpError(403, "only the project's owner can change it"));

    expect(await actions.archiveFeedbackProject({ projectId: "p" })).toEqual({ ok: false, error: "only the project's owner can change it" });
  });
});

describe("setFeedbackSignInOrigins", () => {
  beforeEach(() => {
    store.ownedLinkOrigins.mockResolvedValue(["https://proto.example.com"]);
  });

  it("should save the checked origins, keeping one the hub-wide list has, and say how many repeats it merged", async () => {
    store.setSignInOrigins.mockResolvedValue({ id: "p" });

    expect(
      await actions.setFeedbackSignInOrigins({
        projectId: "p",
        origins: ["https://idam-sim.example.com", "https://other.example.com/", "https://other.example.com"]
      })
    ).toEqual({ ok: true, project: { id: "p" }, merged: 1 });
    expect(store.setSignInOrigins).toHaveBeenCalledWith({}, "alice-oid", "p", ["https://idam-sim.example.com", "https://other.example.com"]);
  });

  it("should refuse the address of one of the project's links, naming its row", async () => {
    expect(await actions.setFeedbackSignInOrigins({ projectId: "p", origins: ["https://ok.example.com", "https://proto.example.com"] })).toEqual({
      ok: false,
      error: "sign_in_origins.1: that is this prototype's own address"
    });
    expect(store.setSignInOrigins).not.toHaveBeenCalled();
  });

  it("should check ownership before resolving any address", async () => {
    store.ownedLinkOrigins.mockRejectedValue(new HttpError(403, "only the project's owner can change it"));
    resolves = false;

    expect(await actions.setFeedbackSignInOrigins({ projectId: "p", origins: ["https://gone.example.com"] })).toEqual({
      ok: false,
      error: "only the project's owner can change it"
    });
    expect(store.setSignInOrigins).not.toHaveBeenCalled();
  });

  it("should refuse an origin with a path, naming its row, and save nothing", async () => {
    expect(await actions.setFeedbackSignInOrigins({ projectId: "p", origins: ["https://ok.example.com", "https://idam.example.com/login"] })).toEqual({
      ok: false,
      error: "sign_in_origins.1: must be an origin only, with no path, query or fragment"
    });
    expect(store.setSignInOrigins).not.toHaveBeenCalled();
  });

  it("should refuse an origin that has no public address, naming its row", async () => {
    resolves = false;

    expect(await actions.setFeedbackSignInOrigins({ projectId: "p", origins: ["https://gone.example.com"] })).toEqual({
      ok: false,
      error: "sign_in_origins.0: must be on the public internet"
    });
    expect(store.setSignInOrigins).not.toHaveBeenCalled();
  });

  it("should show the store's refusal, such as a member who is not the owner", async () => {
    store.setSignInOrigins.mockRejectedValue(new HttpError(403, "only the project's owner can change it"));

    expect(await actions.setFeedbackSignInOrigins({ projectId: "p", origins: [] })).toEqual({ ok: false, error: "only the project's owner can change it" });
  });

  it("should do nothing when feedback is off", async () => {
    enabled = false;

    expect(await actions.setFeedbackSignInOrigins({ projectId: "p", origins: [] })).toMatchObject({ ok: false });
    expect(store.setSignInOrigins).not.toHaveBeenCalled();
  });
});

describe("the team's replies", () => {
  it("should reply and resolve through the project's scope", async () => {
    threads.replyToThread.mockResolvedValue({ id: "c" });
    threads.patchThread.mockResolvedValue({ id: "t" });

    expect(await actions.replyToFeedbackThread({ projectId: "p", threadId: "t", body: " Thanks " })).toEqual({ ok: true, comment: { id: "c" } });
    expect(threads.replyToThread).toHaveBeenCalledWith({}, "alice-oid", { projectId: "p" }, "t", "Thanks");
    expect(await actions.setFeedbackThreadStatus({ projectId: "p", threadId: "t", status: "resolved" })).toEqual({ ok: true, thread: { id: "t" } });
    expect(threads.patchThread).toHaveBeenCalledWith({}, "alice-oid", { projectId: "p" }, "t", { status: "resolved" });
  });

  it("should refuse a status other than open or resolved", async () => {
    expect(await actions.setFeedbackThreadStatus({ projectId: "p", threadId: "t", status: "detached" })).toEqual({
      ok: false,
      error: "status: must be open or resolved"
    });
  });
});

describe("probeFeedbackLink", () => {
  it("should answer what the probe found", async () => {
    probeTarget.mockResolvedValue({ result: "pass", status: 200, reason: "it answered 200" });

    expect(await actions.probeFeedbackLink({ url: " https://proto.example.com " })).toEqual({
      ok: true,
      probe: { result: "pass", status: 200, reason: "it answered 200" }
    });
    expect(probeTarget).toHaveBeenCalledWith("https://proto.example.com");
  });
});

describe("markFeedbackMentionsSeen", () => {
  beforeEach(() => {
    enabled = true;
    mentions.markMentionsSeen.mockReset();
  });

  it("should mark the viewer's mentions on the comments given, ignoring anything that is not an id", async () => {
    mentions.markMentionsSeen.mockResolvedValue(1);
    const { revalidatePath } = await import("next/cache");
    vi.mocked(revalidatePath).mockClear();

    expect(await actions.markFeedbackMentionsSeen({ commentIds: ["c1", 7, "c2"] })).toEqual({ ok: true });

    expect(mentions.markMentionsSeen).toHaveBeenCalledWith({}, "alice-oid", ["c1", "c2"]);
    expect(revalidatePath).toHaveBeenCalledWith("/assistant", "layout");
  });

  it("should re-render nothing when nothing was newly seen, and mark nothing when given no list", async () => {
    mentions.markMentionsSeen.mockResolvedValue(0);
    const { revalidatePath } = await import("next/cache");
    vi.mocked(revalidatePath).mockClear();

    expect(await actions.markFeedbackMentionsSeen({ commentIds: "c1" })).toEqual({ ok: true });

    expect(mentions.markMentionsSeen).toHaveBeenCalledWith({}, "alice-oid", []);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("should refuse while prototype feedback is off", async () => {
    enabled = false;

    expect(await actions.markFeedbackMentionsSeen({ commentIds: [] })).toEqual({ ok: false, error: "prototype feedback is not available on this deployment" });
    expect(mentions.markMentionsSeen).not.toHaveBeenCalled();
  });
});

describe("setFeedbackTheme", () => {
  beforeEach(() => {
    enabled = true;
    refinements.setThreadsTheme.mockReset().mockResolvedValue(2);
  });

  it("should give the chosen threads the theme, as the store checks it, and say how many changed", async () => {
    expect(await actions.setFeedbackTheme({ projectId: "p1", threadIds: ["t1", 3, "t2"], theme: "  Court  fees " })).toEqual({ ok: true, changed: 2 });

    expect(refinements.setThreadsTheme).toHaveBeenCalledWith({}, "alice-oid", "p1", ["t1", "t2"], "Court fees");
  });

  it("should clear a theme, and refuse one too long without asking the store", async () => {
    await actions.setFeedbackTheme({ projectId: "p1", threadIds: "t1", theme: null });
    expect(refinements.setThreadsTheme).toHaveBeenCalledWith({}, "alice-oid", "p1", [], null);

    refinements.setThreadsTheme.mockClear();
    expect(await actions.setFeedbackTheme({ projectId: "p1", threadIds: ["t1"], theme: "x".repeat(61) })).toEqual({
      ok: false,
      error: "Keep the theme to 60 characters"
    });
    expect(refinements.setThreadsTheme).not.toHaveBeenCalled();
    expect(await actions.setFeedbackTheme({ projectId: "p1", threadIds: ["t1"], theme: 7 })).toEqual({
      ok: false,
      error: "theme: must be text, or null to clear it"
    });
  });

  it("should refuse while prototype feedback is off", async () => {
    enabled = false;

    expect((await actions.setFeedbackTheme({ projectId: "p1", threadIds: [], theme: "x" })).ok).toBe(false);
  });
});

describe("refineFeedback", () => {
  const T = (id: string, linkId = "l1") => ({
    id,
    linkId,
    pagePath: "/start",
    pageTitle: null,
    theme: null,
    anchor: { selector: "#x", text: "Start now", tag: "a", rect: { x: 0, y: 0, width: 1, height: 1 }, viewport: { width: 1, height: 1 } },
    status: "open",
    createdAt: "2026-11-10T10:00:00.000Z",
    comments: [{ id: `${id}-c`, author: { oid: "ben", name: "Ben" }, body: `about ${id}`, createdAt: "2026-11-10T10:00:00.000Z", mentions: [] }]
  });

  beforeEach(() => {
    enabled = true;
    refinements.refinableThreads.mockReset().mockResolvedValue(["t1", "t2"]);
    refinements.recordRefinement.mockReset().mockResolvedValue(undefined);
    store.getProject.mockReset().mockResolvedValue({ name: "Claims", signInOrigins: [], links: [{ id: "l1", label: "Version 1" }] });
    threads.listThreads.mockReset().mockResolvedValue([T("t1"), T("t2"), T("t3")]);
    startConversation.mockReset().mockResolvedValue({ ok: true, id: "conv-1" });
  });

  it("should start a conversation with the refinable threads, record it, and answer its id", async () => {
    expect(await actions.refineFeedback({ projectId: "p1", threadIds: ["t1", "t2", 9], mode: "each" })).toEqual({ ok: true, id: "conv-1" });

    expect(refinements.refinableThreads).toHaveBeenCalledWith({}, "alice-oid", "p1", ["t1", "t2"]);
    const request = startConversation.mock.calls[0]?.[0] as { product: string; title: string; body: string };
    expect(request.title).toMatch(/^Refine feedback: Claims, /);
    expect(request.body).toContain("about t1");
    expect(request.body).toContain("about t2");
    expect(request.body).not.toContain("about t3");
    expect(request.body).not.toContain("Version 1");
    expect(refinements.recordRefinement).toHaveBeenCalledWith({}, "alice-oid", "p1", "conv-1", ["t1", "t2"]);
    expect(Object.keys(startConversation.mock.calls[0]?.[0] as object).sort()).toEqual(["body", "product", "title"]);
  });

  it("should name each comment's link when the project has more than one", async () => {
    store.getProject.mockResolvedValue({
      name: "Claims",
      links: [
        { id: "l1", label: "Version 1" },
        { id: "l2", label: "Version 2" }
      ]
    });
    threads.listThreads.mockResolvedValue([T("t1", "l2"), T("t2", "gone")]);

    await actions.refineFeedback({ projectId: "p1", threadIds: ["t1", "t2"], mode: "each" });

    const [[request]] = startConversation.mock.calls as [[{ body: string }]];
    const body = request.body;
    expect(body).toContain("On /start, Version 2,");
    expect(body).toContain("On /start, a removed link,");
  });

  it("should pass on why the conversation could not start, and record nothing", async () => {
    startConversation.mockResolvedValue({ ok: false, error: "Connect GitHub and Claude to start chatting" });

    expect(await actions.refineFeedback({ projectId: "p1", threadIds: ["t1"], mode: "each" })).toEqual({
      ok: false,
      error: "Connect GitHub and Claude to start chatting"
    });
    expect(refinements.recordRefinement).not.toHaveBeenCalled();
  });

  it("should refuse a mode that is neither one nor each, before starting anything", async () => {
    expect(await actions.refineFeedback({ projectId: "p1", threadIds: ["t1"], mode: "all" })).toEqual({ ok: false, error: "mode: must be one or each" });
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("should ask for one story when that is the mode", async () => {
    await actions.refineFeedback({ projectId: "p1", threadIds: ["t1"], mode: "one" });

    const [[request]] = startConversation.mock.calls as [[{ body: string }]];
    expect(request.body).toContain("Please turn these comments into one Jira story.");
  });

  it("should delete the chat it started when the refinement cannot be recorded, and say why", async () => {
    refinements.recordRefinement.mockRejectedValue(new HttpError(409, "that project is archived"));
    deleteConversation.mockReset().mockResolvedValue({ ok: true });

    expect(await actions.refineFeedback({ projectId: "p1", threadIds: ["t1"], mode: "each" })).toEqual({ ok: false, error: "that project is archived" });
    expect(deleteConversation).toHaveBeenCalledWith({ conversationId: "conv-1" });
  });

  it("should refuse while prototype feedback is off", async () => {
    enabled = false;

    expect((await actions.refineFeedback({ projectId: "p1", threadIds: ["t1"], mode: "each" })).ok).toBe(false);
    expect(startConversation).not.toHaveBeenCalled();
  });
});

describe("generateFeedbackScenarios", () => {
  const PROJECT = {
    id: "p1",
    name: "Claims",
    access: "member",
    archivedAt: null,
    signInOrigins: ["https://project-idam.example.com"],
    links: [
      { id: "l1", label: "Version 1", origin: "https://claims.example.com", revokedAt: null },
      { id: "l2", label: "Old", origin: "https://old.example.com", revokedAt: "2026-11-01T00:00:00.000Z" }
    ]
  };

  beforeEach(() => {
    enabled = true;
    store.getProject.mockReset().mockResolvedValue(PROJECT);
    generation.recordGeneration.mockReset().mockResolvedValue(undefined);
    runStore.listScenarioSecretNames.mockReset().mockResolvedValue(["PASSWORD"]);
    startConversation.mockReset().mockImplementation(async ({ beforeSend }: { beforeSend: (id: string) => Promise<void> }) => {
      await beforeSend("conv-1");
      return { ok: true, id: "conv-1" };
    });
    deleteConversation.mockReset().mockResolvedValue({ ok: true });
  });

  it("should start a conversation from the epics and stories, record it, and answer its id", async () => {
    const result = await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-10", 4], stories: "Rule: start", sources: ["a.feature"] });

    expect(result).toEqual({ ok: true, id: "conv-1" });
    const [[request]] = startConversation.mock.calls as [[{ title: string; body: string }]];
    expect(request.title).toMatch(/^Write scenarios: Claims, /);
    expect(request.body).toContain("Jira epics: HDPI-10");
    expect(request.body).toContain("Rule: start");
    expect(request.body).toContain("- Version 1: https://claims.example.com");
    expect(request.body).not.toContain("old.example.com");
    expect(request.body).toContain("- https://idam-sim.example.com");
    expect(request.body).toContain("- https://project-idam.example.com");
    expect(request.body).toContain("- PASSWORD");
    expect(generation.recordGeneration).toHaveBeenCalledWith({}, "alice-oid", "p1", "conv-1", {
      jiraKeys: ["HDPI-10"],
      sources: ["a.feature"],
      linkLabel: null
    });
  });

  it("should refuse input the schema does not allow, before starting anything", async () => {
    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "" })).toEqual({
      ok: false,
      error: "stories: give at least one Jira epic key or some stories"
    });
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("should refuse a link label no live link has", async () => {
    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "", linkLabel: "Old" })).toEqual({
      ok: false,
      error: 'linkLabel: no live link is labelled "Old"'
    });
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("should refuse a viewer who is not on the team, and an archived project", async () => {
    store.getProject.mockResolvedValue({ ...PROJECT, access: "none" });
    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "" })).toEqual({
      ok: false,
      error: "only the project's team can write its scenarios"
    });

    store.getProject.mockResolvedValue({ ...PROJECT, archivedAt: "2026-11-01T00:00:00.000Z" });
    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "" })).toEqual({
      ok: false,
      error: "that project is archived"
    });
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("should refuse a message too long to send, before starting anything", async () => {
    runStore.listScenarioSecretNames.mockResolvedValue(Array.from({ length: 1000 }, (_, i) => `SECRET_${i}_${"x".repeat(40)}`));

    const result = await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "" });

    expect(result).toMatchObject({ ok: false });
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("should record the generation before the first message is sent", async () => {
    const order: string[] = [];
    generation.recordGeneration.mockImplementation(async () => {
      order.push("recorded");
    });
    startConversation.mockImplementation(async ({ beforeSend }: { beforeSend: (id: string) => Promise<void> }) => {
      await beforeSend("conv-1");
      order.push("sent");
      return { ok: true, id: "conv-1" };
    });

    await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "" });

    expect(order).toEqual(["recorded", "sent"]);
  });

  it("should pass on why the conversation could not start, and record nothing", async () => {
    startConversation.mockResolvedValue({ ok: false, error: "Connect GitHub and Claude to start chatting" });

    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "" })).toEqual({
      ok: false,
      error: "Connect GitHub and Claude to start chatting"
    });
    expect(generation.recordGeneration).not.toHaveBeenCalled();
  });

  it("should say why when the generation cannot be recorded", async () => {
    generation.recordGeneration.mockRejectedValue(new HttpError(409, "that project is archived"));

    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "" })).toEqual({
      ok: false,
      error: "that project is archived"
    });
  });

  it("should refuse while prototype feedback is off", async () => {
    enabled = false;

    expect((await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: ["HDPI-1"], stories: "" })).ok).toBe(false);
    expect(startConversation).not.toHaveBeenCalled();
  });
});

describe("generateFeedbackScenarios scoped to an epic", () => {
  const PROJECT = {
    id: "p1",
    name: "Claims",
    access: "member",
    archivedAt: null,
    signInOrigins: [],
    links: [{ id: "l1", label: "Version 1", origin: "https://claims.example.com", revokedAt: null }]
  };
  const story = (over: Record<string, unknown>) => ({
    id: "s",
    title: "T",
    jiraKey: null,
    story: "As a clerk",
    background: "",
    linkLabel: "Version 1",
    acceptanceCriteria: [],
    recipe: null,
    ...over
  });
  const group = (scenarios: unknown[]) => ({ id: "g1", title: "Assess risk", jiraKey: "HDPI-9", position: 0, scenarios });

  beforeEach(() => {
    enabled = true;
    store.getProject.mockReset().mockResolvedValue(PROJECT);
    generation.recordGeneration.mockReset().mockResolvedValue(undefined);
    runStore.listScenarioSecretNames.mockReset().mockResolvedValue([]);
    startConversation.mockReset().mockImplementation(async ({ beforeSend }: { beforeSend: (id: string) => Promise<void> }) => {
      await beforeSend("conv-1");
      return { ok: true, id: "conv-1" };
    });
  });

  it("should name only the epic's stories with no set-up, and scope the request to the epic", async () => {
    scenarioStore.listScenarioGroups.mockResolvedValue([
      group([
        story({ id: "a", title: "Bare", jiraKey: "HDPI-2", story: "As a clerk secret text", background: "Given a landlord" }),
        story({ id: "b", title: "No key" }),
        story({ id: "c", title: "Done", jiraKey: "HDPI-3", recipe: { steps: [], start: "/" } })
      ])
    ]);

    const result = await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1" });

    expect(result).toEqual({ ok: true, id: "conv-1" });
    const [[request]] = startConversation.mock.calls as [[{ body: string }]];
    expect(request.body).toContain('under the epic "Assess risk", Jira key HDPI-9');
    expect(request.body).toContain("- HDPI-2\n- No key");
    expect(request.body).not.toContain("HDPI-3");
    expect(request.body).not.toContain("secret text");
    expect(request.body).not.toContain("Given a landlord");
    expect(request.body).toContain('Leave out "story", "background", "acceptanceCriteria" and "linkLabel"');
    expect(generation.recordGeneration).toHaveBeenCalledWith({}, "alice-oid", "p1", "conv-1", { jiraKeys: ["HDPI-9"], sources: [], linkLabel: null });
  });

  it("should name every story and tell the assistant to replace the set-ups, when the epic is rewritten", async () => {
    scenarioStore.listScenarioGroups.mockResolvedValue([
      group([story({ id: "a", title: "Bare", jiraKey: "HDPI-2" }), story({ id: "c", title: "Done", jiraKey: "HDPI-3", recipe: { steps: [], start: "/" } })])
    ]);

    const result = await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: true });

    expect(result).toEqual({ ok: true, id: "conv-1" });
    const [[request]] = startConversation.mock.calls as [[{ body: string }]];
    expect(request.body).toContain("- HDPI-2\n- HDPI-3");
    expect(request.body).toContain("where a story already has a recipe, replace it with the new one");
  });

  it("should name only the stories with no set-up, when rewrite is false", async () => {
    scenarioStore.listScenarioGroups.mockResolvedValue([
      group([story({ id: "a", title: "Bare", jiraKey: "HDPI-2" }), story({ id: "c", title: "Done", jiraKey: "HDPI-3", recipe: { steps: [], start: "/" } })])
    ]);

    await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: false });

    const [[request]] = startConversation.mock.calls as [[{ body: string }]];
    expect(request.body).not.toContain("HDPI-3");
    expect(request.body).not.toContain("where a story already has a recipe");
  });

  it("should refuse the generation when rewrite is not a boolean or there is no epic", async () => {
    scenarioStore.listScenarioGroups.mockResolvedValue([group([story({})])]);

    await expect(actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: "yes" })).resolves.toEqual({
      ok: false,
      error: "rewrite: must be true or false"
    });
    await expect(actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "x", rewrite: true })).resolves.toEqual({
      ok: false,
      error: "rewrite: needs an epic"
    });
    expect(startConversation).not.toHaveBeenCalled();
  });

  it("should refuse the generation when the epic has no stories to rewrite", async () => {
    scenarioStore.listScenarioGroups.mockResolvedValue([group([])]);

    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1", rewrite: true })).toEqual({
      ok: false,
      error: "that epic has no stories"
    });
  });

  it("should name every story of a large epic in one request that fits the message limit", async () => {
    const stories = Array.from({ length: 40 }, (_, n) => story({ id: `s${n}`, title: `Story ${n}`, jiraKey: `HDPI-${n + 100}`, story: "x".repeat(7000) }));
    scenarioStore.listScenarioGroups.mockResolvedValue([group(stories)]);

    const result = await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1" });

    expect(result).toEqual({ ok: true, id: "conv-1" });
    const [[request]] = startConversation.mock.calls as [[{ body: string }]];
    for (let n = 0; n < 40; n += 1) {
      expect(request.body).toContain(`- HDPI-${n + 100}`);
    }
    expect(request.body.length).toBeLessThanOrEqual(MAX_BODY);
  });

  it("should refuse an epic the project does not have, and one whose stories all have a set-up", async () => {
    scenarioStore.listScenarioGroups.mockResolvedValue([group([story({ recipe: { steps: [], start: "/" } })])]);

    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "g1" })).toEqual({
      ok: false,
      error: "every story in that epic already has a set-up"
    });
    expect(await actions.generateFeedbackScenarios({ projectId: "p1", jiraKeys: [], stories: "", groupId: "other" })).toEqual({
      ok: false,
      error: "that epic is not in this project"
    });
    expect(startConversation).not.toHaveBeenCalled();
  });
});

describe("the epic and story actions", () => {
  const EPIC = { key: "HDPI-1", summary: "Claims", stories: [], url: "https://hmcts.atlassian.net/browse/HDPI-1" };
  const stories = [
    { key: "HDPI-2", summary: "Start", description: "As a landlord", acceptance_criteria: [{ title: "AC1", gherkin: "Given x" }], status: "To Do" },
    { key: "HDPI-3", summary: "Pay", description: "", acceptance_criteria: [], status: null }
  ];
  const PROJECT = { id: "p1", name: "Claims", access: "member", archivedAt: null, signInOrigins: [], links: [] };
  const answer = (results: unknown[]) => jiraLookup.mockResolvedValue({ status: "done", results });

  beforeEach(() => {
    enabled = true;
    for (const fn of Object.values(scenarioStore)) {
      fn.mockReset();
    }
    jiraLookup.mockReset();
    store.getProject.mockReset().mockResolvedValue(PROJECT);
    scenarioStore.addScenarioGroup.mockResolvedValue({ id: "g9", added: 2, skipped: 0, left: 0 });
    scenarioStore.addScenarios.mockResolvedValue({ added: 2, skipped: 0, left: 0 });
  });

  it("should add an epic by name without asking Jira", async () => {
    const result = await actions.addFeedbackEpic({ projectId: "p1", title: " Claims ", jira: "", importStories: false });

    expect(result).toEqual({ ok: true, id: "g9", imported: null });
    expect(scenarioStore.addScenarioGroup).toHaveBeenCalledWith({}, "alice-oid", "p1", { title: "Claims" }, []);
    expect(jiraLookup).not.toHaveBeenCalled();
  });

  it("should name an epic by its Jira summary, and bring its stories in, when given a link and the box is ticked", async () => {
    answer([{ ...EPIC, stories }]);

    const result = await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "https://hmcts.atlassian.net/browse/HDPI-1", importStories: true });

    expect(result).toEqual({ ok: true, id: "g9", imported: { added: 2, updated: 0, skipped: 0, left: 0, truncated: false, incomplete: false } });
    expect(jiraLookup).toHaveBeenCalledWith("jira_epic", "HDPI-1", undefined);
    expect(scenarioStore.addScenarioGroup).toHaveBeenCalledWith({}, "alice-oid", "p1", { title: "Claims", jiraKey: "HDPI-1" }, [
      { title: "Start", jiraKey: "HDPI-2", story: "As a landlord", acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }] },
      { title: "Pay", jiraKey: "HDPI-3", story: "Pay", acceptanceCriteria: [] }
    ]);
    expect(scenarioStore.addScenarios).not.toHaveBeenCalled();
  });

  it("should report the stories of a new epic that did not fit", async () => {
    answer([{ ...EPIC, stories }]);
    scenarioStore.addScenarioGroup.mockResolvedValue({ id: "g9", added: 1, skipped: 0, left: 1 });

    const result = await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "HDPI-1", importStories: true });

    expect(result).toEqual({ ok: true, id: "g9", imported: { added: 1, updated: 0, skipped: 0, left: 1, truncated: false, incomplete: false } });
  });

  it("should keep the typed name and read nothing from Jira when the box is not ticked", async () => {
    expect(await actions.addFeedbackEpic({ projectId: "p1", title: "Mine", jira: "HDPI-1", importStories: false })).toEqual({
      ok: true,
      id: "g9",
      imported: null
    });

    expect(scenarioStore.addScenarioGroup).toHaveBeenCalledWith({}, "alice-oid", "p1", { title: "Mine", jiraKey: "HDPI-1" }, []);
    expect(jiraLookup).not.toHaveBeenCalled();
  });

  it("should add the stories once when every page of the epic has been read", async () => {
    jiraLookup
      .mockResolvedValueOnce({ status: "done", results: [{ ...EPIC, stories: [stories[0]], next: "1:a" }] })
      .mockResolvedValueOnce({ status: "done", results: [{ ...EPIC, stories: [stories[1]] }] });

    const result = await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "HDPI-1", importStories: true });

    expect(result).toMatchObject({ imported: { truncated: false } });
    expect(jiraLookup.mock.calls).toEqual([
      ["jira_epic", "HDPI-1", undefined],
      ["jira_epic", "HDPI-1", "1:a"]
    ]);
    expect(scenarioStore.addScenarioGroup).toHaveBeenCalledTimes(1);
    expect(scenarioStore.addScenarioGroup.mock.calls[0]?.[4]).toHaveLength(2);
  });

  it("should refresh the epic once with the stories of every page when importing again", async () => {
    scenarioStore.scenarioGroupDetails.mockResolvedValue({ jiraKey: "HDPI-1" });
    scenarioStore.refreshScenarios.mockResolvedValue({ added: 2, updated: 0, skipped: 0, left: 0 });
    jiraLookup
      .mockResolvedValueOnce({ status: "done", results: [{ ...EPIC, stories: [stories[0]], next: "1:a" }] })
      .mockResolvedValueOnce({ status: "done", results: [{ ...EPIC, stories: [stories[1]] }] });

    expect(await actions.importFeedbackEpicStories({ groupId: "g1" })).toEqual({
      ok: true,
      added: 2,
      updated: 0,
      skipped: 0,
      left: 0,
      truncated: false,
      incomplete: false
    });
    expect(scenarioStore.refreshScenarios).toHaveBeenCalledTimes(1);
    expect(scenarioStore.refreshScenarios.mock.calls[0]?.[3]).toHaveLength(2);
  });

  it("should read only the first page when the epic is added without importing its stories", async () => {
    jiraLookup.mockResolvedValue({ status: "done", results: [{ ...EPIC, stories: [stories[0]], next: "1:a" }] });

    await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "HDPI-1", importStories: false });

    expect(jiraLookup).toHaveBeenCalledTimes(1);
    expect(scenarioStore.addScenarioGroup.mock.calls[0]?.[4]).toEqual([]);
  });

  it("should import the stories read and say the rest could not be read when a later page fails", async () => {
    jiraLookup
      .mockResolvedValueOnce({ status: "done", results: [{ ...EPIC, stories: [stories[0]], next: "1:a" }] })
      .mockResolvedValueOnce({ status: "timeout" });

    const result = await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "HDPI-1", importStories: true });

    expect(result).toMatchObject({ imported: { truncated: false, incomplete: true } });
    expect(scenarioStore.addScenarioGroup.mock.calls[0]?.[4]).toHaveLength(1);
  });

  it("should say the stories were cut when a pod without paging stops at the first page", async () => {
    answer([{ ...EPIC, stories, truncated: true }]);

    expect(await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "HDPI-1", importStories: true })).toMatchObject({ imported: { truncated: true } });
    expect(jiraLookup).toHaveBeenCalledTimes(1);
  });

  it("should say the stories were cut when Jira has more than one read can carry", async () => {
    answer([{ ...EPIC, stories, truncated: true }]);

    expect(await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "HDPI-1", importStories: true })).toMatchObject({ imported: { truncated: true } });
  });

  it("should add nothing, and say why, when Jira cannot be read", async () => {
    jiraLookup.mockResolvedValue({ status: "signed_out" });

    expect(await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "HDPI-1", importStories: true })).toEqual({
      ok: false,
      error: expect.stringContaining("not signed in to Atlassian")
    });
    expect(scenarioStore.addScenarioGroup).not.toHaveBeenCalled();
  });

  it("should refuse a Jira value that is not a link or key, and an epic with neither name nor link", async () => {
    expect(await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "nope", importStories: true })).toEqual({
      ok: false,
      error: expect.stringContaining("not a Jira link or key")
    });
    expect(await actions.addFeedbackEpic({ projectId: "p1", title: "", jira: "", importStories: true })).toEqual({
      ok: false,
      error: "title: give a name or a Jira epic link"
    });
    expect(scenarioStore.addScenarioGroup).not.toHaveBeenCalled();
  });

  it("should import an epic's stories again from its key, and refuse an epic with none", async () => {
    scenarioStore.scenarioGroupDetails.mockResolvedValueOnce({ projectId: "p1", title: "Claims", jiraKey: "HDPI-1" });
    answer([{ ...EPIC, stories }]);
    scenarioStore.refreshScenarios.mockResolvedValue({ added: 1, updated: 3, skipped: 1, left: 0 });

    expect(await actions.importFeedbackEpicStories({ groupId: "g1" })).toEqual({
      ok: true,
      added: 1,
      updated: 3,
      skipped: 1,
      left: 0,
      truncated: false,
      incomplete: false
    });
    expect(scenarioStore.refreshScenarios).toHaveBeenCalledWith({}, "alice-oid", "g1", [
      { title: "Start", jiraKey: "HDPI-2", story: "As a landlord", acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }] },
      { title: "Pay", jiraKey: "HDPI-3", story: "Pay", acceptanceCriteria: [] }
    ]);
    expect(scenarioStore.addScenarios).not.toHaveBeenCalled();
    scenarioStore.scenarioGroupDetails.mockResolvedValueOnce({ projectId: "p1", title: "Claims", jiraKey: null });
    expect(await actions.importFeedbackEpicStories({ groupId: "g1" })).toEqual({ ok: false, error: "that epic has no Jira key to import stories from" });
  });

  it("should add nothing, and say why, when Jira cannot be read for an epic that is imported again", async () => {
    scenarioStore.scenarioGroupDetails.mockResolvedValueOnce({ projectId: "p1", title: "Claims", jiraKey: "HDPI-1" });
    jiraLookup.mockResolvedValue({ status: "timeout" });

    expect(await actions.importFeedbackEpicStories({ groupId: "g1" })).toEqual({ ok: false, error: expect.stringContaining("did not answer in time") });
    expect(scenarioStore.refreshScenarios).not.toHaveBeenCalled();
  });

  it("should change a scenario with its recipe and criteria as JSON text, and refuse text that is not JSON or a patch that changes nothing", async () => {
    scenarioStore.updateScenario.mockResolvedValue({});

    expect(
      await actions.updateFeedbackScenario({
        scenarioId: "s1",
        patch: { title: "New", acceptanceCriteria: JSON.stringify([{ title: "AC1", gherkin: "Given x" }]) }
      })
    ).toEqual({
      ok: true
    });
    expect(scenarioStore.updateScenario).toHaveBeenCalledWith({}, "alice-oid", "s1", {
      title: "New",
      acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }]
    });
    expect(await actions.updateFeedbackScenario({ scenarioId: "s1", patch: { recipe: "{nope" } })).toEqual({
      ok: false,
      error: expect.stringContaining("recipe: that is not valid JSON")
    });
    expect(await actions.updateFeedbackScenario({ scenarioId: "s1", patch: "nothing" })).toEqual({
      ok: false,
      error: expect.stringContaining("nothing to change")
    });
    expect(scenarioStore.updateScenario).toHaveBeenCalledTimes(1);
  });

  it("should set a scenario's demo from JSON text, remove it with null, and refuse one the schema refuses", async () => {
    scenarioStore.updateScenario.mockResolvedValue({});
    const demo = { sections: [{ steps: [{ say: "I start here." }] }] };

    expect(await actions.updateFeedbackScenario({ scenarioId: "s1", patch: { demo: JSON.stringify(demo) } })).toEqual({ ok: true });
    expect(await actions.updateFeedbackScenario({ scenarioId: "s1", patch: { demo: null } })).toEqual({ ok: true });
    expect(await actions.updateFeedbackScenario({ scenarioId: "s1", patch: { demo: JSON.stringify({ sections: [] }) } })).toEqual({
      ok: false,
      error: expect.stringContaining("demo.sections")
    });
    expect(scenarioStore.updateScenario.mock.calls.map((call) => call[3])).toEqual([{ demo }, { demo: null }]);
  });

  it("should refuse an import that is not JSON text", async () => {
    expect(await actions.importFeedbackScenarios({ projectId: "p1", json: 5 })).toEqual({ ok: false, error: "import: must be JSON text" });
    expect(scenarioStore.replaceScenarios).not.toHaveBeenCalled();
  });

  it("should rename, move and delete an epic as the viewer, and refuse a bad direction or title", async () => {
    expect(await actions.renameFeedbackEpic({ groupId: "g1", title: " New " })).toEqual({ ok: true });
    expect(scenarioStore.renameScenarioGroup).toHaveBeenCalledWith({}, "alice-oid", "g1", "New");
    expect(await actions.renameFeedbackEpic({ groupId: "g1", title: " " })).toMatchObject({ ok: false });
    expect(await actions.moveFeedbackEpic({ groupId: "g1", direction: "up" })).toEqual({ ok: true });
    expect(scenarioStore.moveScenarioGroup).toHaveBeenCalledWith({}, "alice-oid", "g1", "up");
    expect(await actions.moveFeedbackEpic({ groupId: "g1", direction: "sideways" })).toEqual({ ok: false, error: "direction: must be up or down" });
    expect(await actions.deleteFeedbackEpic({ groupId: "g1" })).toEqual({ ok: true });
    expect(scenarioStore.deleteScenarioGroup).toHaveBeenCalledWith({}, "alice-oid", "g1");
  });

  it("should fill a story in from Jira for the team, with the epic it is under", async () => {
    answer([
      { key: "HDPI-2", summary: "Start", type: "Story", description: "As a landlord", acceptance_criteria: [], parent_key: "HDPI-1", status: null, url: "u" }
    ]);

    expect(
      await actions.fetchFeedbackStory({ projectId: "p1", jira: "https://hmcts.atlassian.net/jira/software/c/projects/HDPI/boards/1?selectedIssue=HDPI-2" })
    ).toEqual({
      ok: true,
      story: { jiraKey: "HDPI-2", title: "Start", story: "As a landlord", acceptanceCriteria: [], epicKey: "HDPI-1" }
    });
    expect(jiraLookup).toHaveBeenCalledWith("jira_issue", "HDPI-2", undefined);
  });

  it("should refuse to fetch a story for someone off the team, for a bad link, and when Jira cannot be read", async () => {
    store.getProject.mockResolvedValueOnce({ ...PROJECT, access: "none" });
    expect(await actions.fetchFeedbackStory({ projectId: "p1", jira: "HDPI-2" })).toEqual({
      ok: false,
      error: "only the project's team can change its scenarios"
    });
    expect(await actions.fetchFeedbackStory({ projectId: "p1", jira: "nope" })).toEqual({
      ok: false,
      error: expect.stringContaining("not a Jira link or key")
    });
    jiraLookup.mockResolvedValue({ status: "timeout" });
    expect(await actions.fetchFeedbackStory({ projectId: "p1", jira: "HDPI-2" })).toEqual({
      ok: false,
      error: expect.stringContaining("did not answer in time")
    });
  });

  it("should add a story with its criteria, reading a pasted Jira link as its key, and no recipe when none is typed", async () => {
    const scenario = {
      title: "Start",
      jiraKey: "https://hmcts.atlassian.net/browse/HDPI-2",
      story: "As a landlord",
      background: "",
      linkId: "",
      acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }],
      recipe: " "
    };

    expect(await actions.addFeedbackScenario({ groupId: "g1", scenario })).toEqual({ ok: true });
    expect(scenarioStore.addScenarios).toHaveBeenCalledWith({}, "alice-oid", "g1", [
      { title: "Start", jiraKey: "HDPI-2", story: "As a landlord", acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }] }
    ]);
  });

  it("should take the recipe and criteria as JSON text, and refuse text that is not JSON", async () => {
    const recipe = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" };

    expect(
      await actions.addFeedbackScenario({ groupId: "g1", scenario: { title: "T", story: "S", recipe: JSON.stringify(recipe), acceptanceCriteria: "[]" } })
    ).toEqual({ ok: true });
    expect(scenarioStore.addScenarios.mock.calls[0]?.[3]).toEqual([{ title: "T", story: "S", recipe, acceptanceCriteria: [] }]);
    expect(await actions.addFeedbackScenario({ groupId: "g1", scenario: { title: "T", story: "S", recipe: "{oops" } })).toMatchObject({
      ok: false,
      error: expect.stringContaining("recipe: that is not valid JSON")
    });
  });

  it("should refuse a story whose Jira key is not a key, or that the project already has", async () => {
    expect(await actions.addFeedbackScenario({ groupId: "g1", scenario: { title: "T", story: "S", jiraKey: "nope" } })).toEqual({
      ok: false,
      error: "jiraKey: that is not a Jira link or key"
    });
    scenarioStore.addScenarios.mockResolvedValue({ added: 0, skipped: 1, left: 0 });
    expect(await actions.addFeedbackScenario({ groupId: "g1", scenario: { title: "T", story: "S", jiraKey: "HDPI-2" } })).toEqual({
      ok: false,
      error: "HDPI-2 is already a story in this project"
    });
    expect(await actions.addFeedbackScenario({ groupId: "g1", scenario: "nope" })).toMatchObject({ ok: false });
  });

  it("should refuse every new action while feedback is off", async () => {
    enabled = false;
    const off = { ok: false, error: "prototype feedback is not available on this deployment" };

    expect(await actions.addFeedbackEpic({} as never)).toEqual(off);
    expect(await actions.importFeedbackEpicStories({} as never)).toEqual(off);
    expect(await actions.renameFeedbackEpic({} as never)).toEqual(off);
    expect(await actions.deleteFeedbackEpic({} as never)).toEqual(off);
    expect(await actions.moveFeedbackEpic({} as never)).toEqual(off);
    expect(await actions.fetchFeedbackStory({} as never)).toEqual(off);
    expect(await actions.addFeedbackScenario({} as never)).toEqual(off);
  });
});

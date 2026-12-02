import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as searchRoute } from "../../src/app/api/ui/assistant/search/route.ts";
import { ensureAssistant } from "../../src/assistant/assistant-store.ts";
import type { ConversationRow } from "../../src/assistant/conversation-row.ts";
import { conversationAgent, createConversation, listConversations, renameConversation, touchConversation } from "../../src/assistant/conversation-store.ts";
import { searchConversations } from "../../src/assistant/search-store.ts";
import { isChat } from "../../src/assistant/sidebar.ts";
import {
  type ConversationMark,
  type ConversationMatch,
  conversationMatches,
  type SidebarMatch,
  sidebarGroups,
  sidebarMatches
} from "../../src/assistant/views.ts";
import { pinProject } from "../../src/feedback/nav-store.ts";
import { createProject } from "../../src/feedback/store.ts";
import { directAsPerson } from "../../src/messages/send.ts";
import { byCodePoint } from "../../src/topics/slug.ts";
import { appendEntries } from "../../src/transcripts/store.ts";
import { setDesired } from "../../src/virtual-agents/store.ts";
import { archiveVerification, createVerification, pinVerification } from "../../src/visual-regression/store.ts";
import { insertUser, type Person, person, prisma, resetDatabase } from "./database.ts";
import { jsonOf } from "./routes.ts";

/**
 * Searching the viewer's own Assistant conversations, over the real query: what it matches in a title and in what was
 * said in a chat, and that it never reaches another person's chats, which are owner-only and on no roster.
 */

const ALICE = person("alice");
const BOB = person("bob");

/** A chat of `who`'s, with the messages they sent in it; its title comes from the first, as the real send does. */
async function chat(who: Person, said: readonly string[]): Promise<ConversationRow> {
  const conversation = await createConversation(prisma, who.oid, { product: "pcs" });
  const agentId = await conversationAgent(prisma, conversation);
  for (const [index, body] of said.entries()) {
    await directAsPerson(prisma, who.oid, agentId, body);
    if (index === 0) {
      await touchConversation(prisma, conversation, body);
    }
  }
  return conversation;
}

/** What the assistant answered: a direct message from the chat's agent into the person's own thread. */
async function answered(conversation: ConversationRow, who: Person, body: string): Promise<void> {
  const agentId = await conversationAgent(prisma, conversation);
  await prisma.message.create({ data: { kind: "direct", authorAgentId: agentId, authorOid: who.oid, targetAgentId: null, body } });
}

async function found(who: Person, query: string): Promise<string[]> {
  return (await conversationMatches(prisma, who.oid, query)).map((chat) => chat.title);
}

async function listed(who: Person): Promise<(string | null)[]> {
  return (await listConversations(prisma, who.oid)).map((chat) => chat.title);
}

/** What the sidebar's own grouped list marks each of their chats with, which a search result has to agree with. */
async function marked(who: Person): Promise<Map<string, ConversationMark>> {
  const groups = await sidebarGroups(prisma, who.oid);
  return new Map(groups.flatMap((group) => group.items).flatMap((item) => (!isChat(item) ? [] : [[item.title, item.mark] as const])));
}

/**
 * The chat with its pod taken off it, which is what a local Claude Code session's conversation is: no `virtual_agent`
 * row behind it.
 *
 * Written straight to the row, because nothing creates one of these yet. The pod is taken off last, after the chat's
 * messages and title are in place, since every write to a conversation announces it and an announcement names a pod.
 */
async function withoutPod(conversation: ConversationRow): Promise<void> {
  await prisma.assistantConversation.update({ where: { id: conversation.id }, data: { virtualAgentId: null } });
}

/** The search as the sidebar asks for it: the signed-in person is the development persona in the cookie. */
async function asked(persona: string, query: string): Promise<ConversationMatch[]> {
  const request = new NextRequest(`http://localhost:3000/api/ui/assistant/search?q=${encodeURIComponent(query)}`, {
    headers: { cookie: `ah_dev_persona=${persona}` }
  });
  const response = await searchRoute(request);
  expect(response.status).toBe(200);
  const { results } = await jsonOf<{ results: SidebarMatch[] }>(response);
  return results.flatMap((result) => (!isChat(result) ? [] : [result]));
}

beforeEach(async () => {
  await resetDatabase();
  await insertUser(ALICE);
  await insertUser(BOB);
  await ensureAssistant(prisma, { oid: ALICE.oid, modelRoute: "own-licence" });
  await ensureAssistant(prisma, { oid: BOB.oid, modelRoute: "own-licence" });
});

afterAll(async () => {
  await prisma.$disconnect();
});

/** A local chat with nothing said in it by anyone but, perhaps, the harness: the entries are its transcript's. */
async function localChat(title: string, entries: readonly { role: "user" | "assistant"; text: string }[]): Promise<ConversationRow> {
  const conversation = await createConversation(prisma, ALICE.oid, { product: "pcs" });
  const agentId = await conversationAgent(prisma, conversation);
  await renameConversation(prisma, ALICE.oid, conversation.id, title);
  // Through the upload, which is what records a chat's first content; a pod chat's title is left alone by it.
  await appendEntries(
    prisma,
    { id: agentId, ownerOid: ALICE.oid },
    "s",
    entries.map((entry, index) => ({
      key: `k${index}`,
      role: entry.role,
      content: { text: entry.text },
      truncated: false,
      redacted: false,
      message_id: null,
      occurred_at: new Date(Date.UTC(2026, 9, 30, 10, 0, index))
    }))
  );
  await withoutPod(conversation);
  return conversation;
}

describe("a chat on the person's own computer with nothing in it", () => {
  const CLEAR = "<command-name>/clear</command-name><command-message>clear</command-message><command-args></command-args>";

  it("should be left out of the list and the search when it has no transcript and no message", async () => {
    await localChat("Possession handle", []);

    expect(await listed(ALICE)).toEqual([]);
    expect(await found(ALICE, "possession")).toEqual([]);
  });

  it("should be left out when all it holds is the harness's record of a command", async () => {
    await localChat("Possession handle", [{ role: "user", text: CLEAR }]);

    expect(await listed(ALICE)).toEqual([]);
    expect(await found(ALICE, "possession")).toEqual([]);
  });

  it("should be listed and found once the person has typed a prompt", async () => {
    await localChat("Possession handle", [
      { role: "user", text: CLEAR },
      { role: "user", text: "look at the possession claim" }
    ]);

    expect(await listed(ALICE)).toEqual(["Possession handle"]);
    expect(await found(ALICE, "possession")).toEqual(["Possession handle"]);
  });

  it("should be listed once the session has answered, whatever the person typed", async () => {
    await localChat("Possession handle", [{ role: "assistant", text: "hello" }]);

    expect(await listed(ALICE)).toEqual(["Possession handle"]);
  });
});

describe("searching conversations", () => {
  it("should find a chat by a word in its title", async () => {
    const conversation = await chat(ALICE, ["Something else entirely"]);
    await renameConversation(prisma, ALICE.oid, conversation.id, "Possession claim notes");

    expect(await found(ALICE, "possession")).toEqual(["Possession claim notes"]);
  });

  it("should find a chat by a word in the title however it was typed", async () => {
    const conversation = await chat(ALICE, ["Something else entirely"]);
    await renameConversation(prisma, ALICE.oid, conversation.id, "Possession claim notes");

    expect(await found(ALICE, "POSSESSION")).toEqual(["Possession claim notes"]);
  });

  // The point of searching in English rather than for the letters typed: "claims" and "claim" are the same word.
  it("should find a chat by a word the person remembers in another form", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, "claims")).toEqual(["The landlord served a possession claim"]);
    expect(await found(ALICE, "serve")).toEqual(["The landlord served a possession claim"]);
  });

  // Results have to arrive while a word is still being typed, or the box answers nothing until it is finished.
  it("should find a chat by the start of a word", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, "posse")).toEqual(["The landlord served a possession claim"]);
  });

  it("should find nothing from the middle of a word, which is not how the words are matched", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, "ssession")).toEqual([]);
  });

  it("should find a chat by a word in a message, and show where it matched, when the title does not carry it", async () => {
    const conversation = await chat(ALICE, ["Help me with a tenancy question", "The landlord served a possession claim last week"]);
    await renameConversation(prisma, ALICE.oid, conversation.id, "Tenancy question");

    const matches = await conversationMatches(prisma, ALICE.oid, "possession");

    expect(matches.map((match) => match.title)).toEqual(["Tenancy question"]);
    // The words around the match, which start at the first one the English dictionary has anything to say about.
    expect(matches[0]?.snippet).toBe("landlord served a possession claim last week");
    expect(matches[0]?.id).toBe(conversation.id);
  });

  it("should find a chat by a word in what the assistant answered", async () => {
    const conversation = await chat(ALICE, ["Help me with a tenancy question"]);
    await answered(conversation, ALICE, "A possession order follows if the claim succeeds");

    expect(await found(ALICE, "possession order")).toEqual(["Help me with a tenancy question"]);
  });

  it("should show nothing of the message when the title is already why the chat matched", async () => {
    const conversation = await chat(ALICE, ["Nothing in here about that"]);
    await renameConversation(prisma, ALICE.oid, conversation.id, "Possession claim notes");

    expect((await conversationMatches(prisma, ALICE.oid, "possession"))[0]?.snippet).toBeNull();
  });

  it("should need every word of the query, wherever each of them is", async () => {
    const both = await chat(ALICE, ["The landlord served a possession claim"]);
    await renameConversation(prisma, ALICE.oid, both.id, "Rent arrears");
    await chat(ALICE, ["A possession claim came through"]);

    // "arrears" is only in one chat's title and "possession" only in its message: both have to match, and do.
    expect(await found(ALICE, "arrears possession")).toEqual(["Rent arrears"]);
  });

  it("should find nothing when only some of the words match", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, "possession adjournment")).toEqual([]);
  });

  it("should find nothing when no chat matches at all", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, "mediation")).toEqual([]);
  });

  it("should find nothing, and ask the database nothing, when the query has no word worth searching for", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, " ")).toEqual([]);
    expect(await found(ALICE, "a")).toEqual([]);
  });

  // Each term goes into a tsquery, whose own language has operators; a term carrying them must be matched, not run.
  it("should match punctuation the person typed rather than reading it as a query of its own", async () => {
    await chat(ALICE, ["The hearing is 100% going ahead"]);
    await chat(ALICE, ["Nothing to do with that"]);

    expect(await found(ALICE, "100%")).toEqual(["The hearing is 100% going ahead"]);
    for (const nonsense of ["&", "!(", "'", ":*", "a&!b", "\\"]) {
      expect(await found(ALICE, `${nonsense}xyzzy`)).toEqual([]);
    }
  });

  /**
   * A path, which is what sent an engineer looking for one of these chats in the first place.
   *
   * Asserted as a match rather than as a miss, which is the only way this can be checked: a term that breaks the
   * query matches nothing, so every "finds nothing" assertion above passes just as well when the query is broken as
   * when it works. The two forms here are the two ways a backslash used to break it — with a colon the query was
   * refused outright and the box reported a connection problem, and without one it quietly became a phrase that
   * could never match.
   */
  it.each([["c:\\temp"], ["src\\main"], ["d:\\logs"]])("should find a chat that mentions a path when %s is searched for", async (query) => {
    await chat(ALICE, ["Where did the build output go?", "The log is in c:\\temp, the dump in d:\\logs and the code in src\\main\\java"]);
    await chat(ALICE, ["Nothing like that here"]);

    // The title carries none of it, so the match is in the message, where a path is actually written.
    expect(await found(ALICE, query)).toEqual(["Where did the build output go?"]);
  });

  // "the" has nothing of its own to match on, so it is dropped rather than left to refuse every chat beside a word
  // that does.
  it("should ignore a word of the query that carries no meaning of its own", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, "the possession")).toEqual(["The landlord served a possession claim"]);
  });

  it("should find nothing when the query is nothing but words that carry no meaning", async () => {
    await chat(ALICE, ["The landlord served a possession claim"]);

    expect(await found(ALICE, "the and of")).toEqual([]);
  });

  it("should answer most recently active first, as the sidebar's own list does", async () => {
    const older = await chat(ALICE, ["A possession claim came through"]);
    const newer = await chat(ALICE, ["Another possession claim"]);
    await touchConversation(prisma, older, "A possession claim came through", new Date(Date.now() - 60_000));
    await touchConversation(prisma, newer, "Another possession claim", new Date());

    expect(await found(ALICE, "possession")).toEqual(["Another possession claim", "A possession claim came through"]);
  });

  it("should leave out a chat whose assistant is being deleted, as the sidebar's own list does", async () => {
    const conversation = await chat(ALICE, ["A possession claim came through"]);

    await setDesired(prisma, ALICE.oid, conversation.virtualAgentId!, "deleted");

    expect(await found(ALICE, "possession")).toEqual([]);
  });

  it("should answer with no more chats than its limit", async () => {
    for (let n = 0; n < 4; n += 1) {
      await chat(ALICE, [`A possession claim, number ${n}`]);
    }

    expect(await searchConversations(prisma, ALICE.oid, "possession", 2)).toHaveLength(2);
  });
});

/**
 * A chat with no pod is the person's own local Claude Code session.
 *
 * Both reads consult the `virtual_agent` row to leave out a chat whose assistant is being deleted, and both used to
 * drop every one of these on the way past: a relation filter on an optional to-one is false for a row with no related
 * virtual agent, and the search's join was an inner one. So each of these is paired with the exclusion that reading
 * is for — a deleted pod's chat still goes, and still goes for the owner's own list as well as their search.
 */
describe("a chat with no assistant behind it", () => {
  it("should list a chat with no assistant among the person's own", async () => {
    const local = await chat(ALICE, ["A possession claim came through"]);
    await withoutPod(local);

    expect(await listed(ALICE)).toEqual(["A possession claim came through"]);
  });

  it("should find a chat with no assistant by a word in its title", async () => {
    const local = await chat(ALICE, ["Nothing in here about that"]);
    await renameConversation(prisma, ALICE.oid, local.id, "Possession claim notes");
    await withoutPod(local);

    expect(await found(ALICE, "possession")).toEqual(["Possession claim notes"]);
  });

  it("should find a chat with no assistant by a word in a message in it", async () => {
    const local = await chat(ALICE, ["Help me with a tenancy question", "The landlord served a possession claim last week"]);
    await renameConversation(prisma, ALICE.oid, local.id, "Tenancy question");
    await withoutPod(local);

    const matches = await conversationMatches(prisma, ALICE.oid, "possession");

    expect(matches.map((match) => match.title)).toEqual(["Tenancy question"]);
    expect(matches[0]?.snippet).toBe("landlord served a possession claim last week");
  });

  it("should still leave out a chat whose assistant is being deleted, and keep the one with no assistant", async () => {
    const local = await chat(ALICE, ["A possession claim with no assistant"]);
    await withoutPod(local);
    const going = await chat(ALICE, ["A possession claim on an assistant being deleted"]);

    await setDesired(prisma, ALICE.oid, going.virtualAgentId!, "deleted");

    expect(await listed(ALICE)).toEqual(["A possession claim with no assistant"]);
    expect(await found(ALICE, "possession")).toEqual(["A possession claim with no assistant"]);
  });

  // The sidebar's results carry the same marker as the rows in the list below them, so the search has to read the
  // column that decides it rather than leave every result looking like a chat on a pod.
  it("should say of each result whether it is a session on the person's own computer", async () => {
    const local = await chat(ALICE, ["A possession claim with no assistant"]);
    await withoutPod(local);
    await chat(ALICE, ["A possession claim on my assistant"]);

    const matches = await conversationMatches(prisma, ALICE.oid, "possession");

    expect(new Map(matches.map((match) => [match.title, match.mark]))).toEqual(
      new Map([
        ["A possession claim with no assistant", { where: "computer", session: "disconnected" }],
        ["A possession claim on my assistant", { where: "assistant", session: "disconnected" }]
      ])
    );
  });

  /**
   * A result's mark is coloured by the state of its session, as a row in the list below it is, so the search's own
   * query has to bring the current agent's status back with each match: without it every laptop found by searching
   * would be marked the same whatever its session was doing.
   */
  it.each([
    ["busy", "working"],
    ["idle", "ready"],
    ["offline", "disconnected"]
  ] as const)("should mark a result that is a local chat as %s with the state of its session", async (status, session) => {
    await chat(ALICE, ["Something on my assistant"]);
    const local = await chat(ALICE, ["A possession claim with no assistant"]);
    await withoutPod(local);
    await prisma.agent.updateMany({ where: { assistantConversationId: local.id }, data: { status } });

    const matches = await conversationMatches(prisma, ALICE.oid, "possession");

    expect(matches.map((match) => match.mark)).toEqual([{ where: "computer", session }]);
  });

  /**
   * Whether a pod chat is marked as one is a fact about the person's whole list, and the sidebar's list and its
   * search are two requests apart: the page renders one and the browser asks the route for the other. Both read it
   * through `showsMarks`, which is what keeps them from answering differently for the same person.
   */
  it("should mark a pod chat the same in the sidebar's list and in the search for the same person", async () => {
    const ON_POD = "A possession claim on my assistant";
    const ON_LAPTOP = "A possession claim with no assistant";
    await chat(ALICE, [ON_POD]);

    // Nothing of theirs is local yet, so neither read marks the pod chat: there is nothing to tell it apart from.
    expect(await marked(ALICE)).toEqual(new Map([[ON_POD, null]]));
    expect(new Map((await asked("alice", "possession")).map((match) => [match.title, match.mark]))).toEqual(new Map([[ON_POD, null]]));

    await withoutPod(await chat(ALICE, [ON_LAPTOP]));

    const mixed = new Map([
      [ON_LAPTOP, { where: "computer", session: "disconnected" }],
      [ON_POD, { where: "assistant", session: "disconnected" }]
    ]);
    expect(await marked(ALICE)).toEqual(mixed);
    expect(new Map((await asked("alice", "possession")).map((match) => [match.title, match.mark]))).toEqual(mixed);
  });

  it("should mark no chat when every one of the person's chats is on their own computer", async () => {
    await withoutPod(await chat(ALICE, ["A possession claim with no assistant"]));

    expect(await marked(ALICE)).toEqual(new Map([["A possession claim with no assistant", null]]));
    expect((await asked("alice", "possession")).map((match) => match.mark)).toEqual([null]);
  });

  it("should find nothing of another person's chat that has no assistant either", async () => {
    const local = await chat(BOB, ["Bob asked about a possession claim"]);
    await withoutPod(local);

    expect(await found(ALICE, "possession")).toEqual([]);
    expect(await listed(ALICE)).toEqual([]);
  });
});

/**
 * The half that matters. A conversation is its owner's, and a share of one is reached by its own address rather than
 * offered among anybody's chats, so search is the one surface that could have widened. Each of these asserts that
 * the *same words* that find a person's own chat find nothing at all for anybody else — by title, by what they
 * wrote, and by what the assistant answered them — so the test fails both if the query stopped filtering by owner
 * and if it filtered by something weaker, such as the virtual agent.
 */
describe("searching someone else's conversations", () => {
  let bobsTitle: string;

  beforeEach(async () => {
    const titled = await chat(BOB, ["Nothing about that in here"]);
    await renameConversation(prisma, BOB.oid, titled.id, "Possession claim notes");
    const said = await chat(BOB, ["Bob asked about a possession claim"]);
    await answered(said, BOB, "An adjournment is possible");
    bobsTitle = "Possession claim notes";
  });

  it("should find nothing of another person's chats, by title or by anything said in them", async () => {
    expect(await found(ALICE, "possession")).toEqual([]);
    expect(await found(ALICE, "adjournment")).toEqual([]);
    expect(await found(ALICE, "bob")).toEqual([]);
  });

  it("should still find them for the person they belong to", async () => {
    expect(await found(BOB, "possession")).toEqual(expect.arrayContaining([bobsTitle]));
    expect(await found(BOB, "adjournment")).toEqual(["Bob asked about a possession claim"]);
  });

  it("should find only the signed-in person's own chats when the sidebar asks", async () => {
    await chat(ALICE, ["Alice asked about a possession claim"]);

    expect((await asked("alice", "possession")).map((chat) => chat.title)).toEqual(["Alice asked about a possession claim"]);
    expect((await asked("bob", "possession")).map((chat) => chat.title).sort(byCodePoint)).toEqual(["Bob asked about a possession claim", bobsTitle]);
  });

  it("should find nothing for a person who has no chats of their own", async () => {
    expect(await asked("carol", "possession")).toEqual([]);
  });
});

describe("feedback projects beside the chats", () => {
  beforeEach(() => {
    vi.stubEnv("FEEDBACK_ENABLED", "true");
    vi.stubEnv("AGENT_HUB_VIEWER_HOST", "agent-hub-viewer.aat.platform.hmcts.net");
    vi.stubEnv("ENTRA_REDIRECT_URI", "https://agent-hub.aat.platform.hmcts.net/auth/callback");
    vi.stubEnv("SESSION_SECRET", "s".repeat(32));
    vi.stubEnv("FEEDBACK_STORAGE_ACCOUNT_URL", "https://dtsseagenthubaat.blob.core.windows.net");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function project(name: string): Promise<string> {
    const made = await createProject(prisma, ALICE.oid, {
      name,
      links: [{ label: "Version 1", targetUrl: "https://claims-v1.herokuapp.com/start", prototypeVersion: null }],
      memberOids: [BOB.oid],
      maskInputs: false,
      retentionDays: 90
    });
    return made.id;
  }

  async function sidebar(who: Person) {
    return (await sidebarGroups(prisma, who.oid)).flatMap((group) => group.items.map((item) => ({ group: group.label, item })));
  }

  it("should list a project with the chats and mark every row once the list holds both", async () => {
    await chat(ALICE, ["A possession claim on my assistant"]);
    const id = await project("Possession prototype");

    const rows = await sidebar(ALICE);

    expect(rows.map(({ item }) => [item.kind, item.title])).toEqual([
      ["feedback", "Possession prototype"],
      ["cloud", "A possession claim on my assistant"]
    ]);
    expect(rows.map(({ item }) => (!isChat(item) ? item.marked : item.mark !== null))).toEqual([true, true]);
    expect(rows[0]?.item.id).toBe(id);
  });

  it("should mark nothing when the person has projects and no chats", async () => {
    await project("Possession prototype");

    expect((await sidebar(BOB)).map(({ item }) => (!isChat(item) ? item.marked : item.mark))).toEqual([false]);
  });

  it("should put a project the person pinned in Pinned", async () => {
    await chat(BOB, ["A possession claim on my assistant"]);
    const id = await project("Possession prototype");
    await pinProject(prisma, BOB.oid, id, true);

    expect((await sidebar(BOB)).map(({ group, item }) => [group, item.title])).toEqual([
      ["Pinned", "Possession prototype"],
      ["Today", "A possession claim on my assistant"]
    ]);
    expect((await sidebar(ALICE)).map(({ group }) => group)).toEqual(["Today"]);
  });

  it("should find a project by its name in the sidebar's search, marked as the list marks it", async () => {
    await chat(ALICE, ["A possession claim on my assistant"]);
    const id = await project("Possession prototype");
    const request = new NextRequest("http://localhost:3000/api/ui/assistant/search?q=possession", { headers: { cookie: "ah_dev_persona=alice" } });

    const { results } = await jsonOf<{ results: SidebarMatch[] }>(await searchRoute(request));

    expect(results.map((result) => [result.kind, result.title])).toEqual([
      ["feedback", "Possession prototype"],
      ["cloud", "A possession claim on my assistant"]
    ]);
    expect(results[0]).toMatchObject({ id, marked: true });
    expect(results[1]).toMatchObject({ mark: { where: "assistant" } });
  });

  it("should leave the projects out of the list and the search while feedback is off", async () => {
    vi.stubEnv("FEEDBACK_ENABLED", "false");
    await chat(ALICE, ["A possession claim on my assistant"]);
    await project("Possession prototype");

    expect((await sidebar(ALICE)).map(({ item }) => [item.kind, !isChat(item) ? item.marked : item.mark])).toEqual([["cloud", null]]);
    expect((await sidebarMatches(prisma, ALICE.oid, "possession")).map((result) => result.kind)).toEqual(["cloud"]);
  });
});

describe("visual regression verifications beside the chats", () => {
  beforeEach(() => {
    vi.stubEnv("VISUAL_REGRESSION_ENABLED", "true");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function verification(name: string): Promise<string> {
    const made = await createVerification(prisma, ALICE.oid, {
      name,
      comparison: "pip-cath",
      targetUrl: null,
      scope: "all",
      scopeValue: null,
      memberOids: [BOB.oid],
      retentionDays: 30
    });
    return made.id;
  }

  async function sidebar(who: Person) {
    return (await sidebarGroups(prisma, who.oid)).flatMap((group) => group.items.map((item) => ({ group: group.label, item })));
  }

  it("should list a verification with the chats and mark every row once the list holds both", async () => {
    await chat(ALICE, ["A possession claim on my assistant"]);
    const id = await verification("Possession release 4");

    const rows = await sidebar(ALICE);

    expect(rows.map(({ item }) => [item.kind, item.title])).toEqual([
      ["verification", "Possession release 4"],
      ["cloud", "A possession claim on my assistant"]
    ]);
    expect(rows.map(({ item }) => (!isChat(item) ? item.marked : item.mark !== null))).toEqual([true, true]);
    expect(rows[0]?.item).toMatchObject({ id, archivable: true });
  });

  it("should list it to its team, who may not archive it, and put it in Pinned for whoever pinned it", async () => {
    const id = await verification("Possession release 4");
    await pinVerification(prisma, BOB.oid, id, true);

    expect((await sidebar(BOB)).map(({ group, item }) => [group, item.kind, !isChat(item) && item.kind === "verification" && item.archivable])).toEqual([
      ["Pinned", "verification", false]
    ]);
    expect((await sidebar(ALICE)).map(({ group }) => group)).toEqual(["Today"]);
  });

  it("should leave an archived verification out of the list", async () => {
    const id = await verification("Possession release 4");
    await archiveVerification(prisma, ALICE.oid, id);

    expect(await sidebar(ALICE)).toEqual([]);
  });

  it("should find a verification by its name in the sidebar's search, marked as the list marks it", async () => {
    await chat(ALICE, ["A possession claim on my assistant"]);
    const id = await verification("Possession release 4");
    const request = new NextRequest("http://localhost:3000/api/ui/assistant/search?q=possession", { headers: { cookie: "ah_dev_persona=alice" } });

    const { results } = await jsonOf<{ results: SidebarMatch[] }>(await searchRoute(request));

    expect(results.map((result) => [result.kind, result.title])).toEqual([
      ["verification", "Possession release 4"],
      ["cloud", "A possession claim on my assistant"]
    ]);
    expect(results[0]).toMatchObject({ id, marked: true });
  });

  it("should leave the verifications out of the list and the search while the tool is off", async () => {
    vi.stubEnv("VISUAL_REGRESSION_ENABLED", "false");
    await chat(ALICE, ["A possession claim on my assistant"]);
    await verification("Possession release 4");

    expect((await sidebar(ALICE)).map(({ item }) => [item.kind, !isChat(item) ? item.marked : item.mark])).toEqual([["cloud", null]]);
    expect((await sidebarMatches(prisma, ALICE.oid, "possession")).map((result) => result.kind)).toEqual(["cloud"]);
  });
});

import { canConnectMicrosoft } from "../access/rules.ts";
import type { CredentialKind } from "../credentials/names.ts";
import type { CredentialStatus } from "../credentials/store.ts";
import { CONNECT_PATH } from "../microsoft/microsoft.ts";
import type { ModelRoute } from "../viewer/identity.ts";
import type { VirtualAgentStatus } from "../virtual-agents/lifecycle.ts";
import type { LoginView } from "../virtual-agents/logins.ts";
import { assistantSettingsPath } from "../web/home.ts";
import type { ConnectionsAsk } from "./onboarding.ts";

/**
 * The sign-ins the hub holds for a person, as the Assistant's settings show them, and the prompt the sidebar shows
 * when one of them needs the person. Pure: the dialog renders what `connections` returns.
 */

/** What settings needs to list the person's sign-ins, or why it cannot. */
export interface ConnectionsData {
  /** How this assistant's agents reach Claude, which both the model-access row and Azure's wording follow. */
  route: ModelRoute;
  /** The sign-ins the person's assistant asks for, needed ones first. */
  kinds: CredentialKind[];
  statuses: CredentialStatus[];
  logins: LoginView[];
  /** Why the hub cannot read their credentials, which is not the same as their having none. */
  unavailable: string | null;
}

/**
 * The sign-ins out of what a page already loaded for the getting-ready screen. Credentials the hub cannot read leave
 * the list empty and say why, so settings never reads as "nothing connected" when it simply does not know.
 */
export function connectionsData(
  assistant: { modelRoute: ModelRoute; needed: CredentialKind[]; optional: CredentialKind[]; logins: LoginView[] },
  credentials: { available: true; statuses: CredentialStatus[] } | { available: false; reason: string }
): ConnectionsData {
  return {
    route: assistant.modelRoute,
    kinds: [...assistant.needed, ...assistant.optional],
    statuses: credentials.available ? credentials.statuses : [],
    logins: assistant.logins,
    unavailable: credentials.available ? null : credentials.reason
  };
}

/** Each sign-in in words for someone who has never configured one. The Assistant's one wording for them. */
export interface Connector {
  name: string;
  /** The letters the dialog shows in place of a logo. */
  initial: string;
  desc: string;
  /**
   * What the person pastes to connect it, or `null` when the only way in is the sign-in their assistant relays. A
   * kind with nothing relayed has to have one, or nothing on any surface connects it.
   */
  paste: string | null;
  /**
   * Whether the person's assistant signs in to it and relays a code or a link for them to finish, which is what
   * `reconnectSignIn` can restart it for. A kind can do both: Claude's pod relays `claude setup-token`'s link, and
   * someone who has run that themselves can paste the token it printed instead.
   */
  relays: boolean;
  /**
   * Where the thing to paste comes from, in words for someone who has never made one, with a link to the page it is
   * made on when there is one. `null` for a kind with nothing to paste.
   */
  help: { text: string; link: { href: string; label: string } | null } | null;
}

/**
 * Every kind of credential in the Assistant's words, or `null` for one that is not a connection. The Assistant's
 * only copy of this: the getting-ready screen and the settings dialog both read it, and a second list behind one of
 * them drifts from the wording of the ask that sent the person there.
 *
 * Total over `CredentialKind` so the compiler, and not a person reading a screen, finds the next kind added: a
 * missing entry here is a credential the hub can wait for and no surface can show.
 */
export const CONNECTORS = {
  github: { name: "GitHub", initial: "G", desc: "Read repositories and open pull requests", paste: null, relays: true, help: null },
  azure: { name: "Azure", initial: "Az", desc: "Your HMCTS account, for pipelines and environments (optional)", paste: null, relays: true, help: null },
  atlassian: { name: "Atlassian", initial: "A", desc: "Jira tickets and Confluence pages (optional)", paste: null, relays: true, help: null },
  jenkins: {
    name: "Jenkins",
    initial: "J",
    desc: "Builds and pipelines on Jenkins (optional)",
    paste: "Jenkins API token",
    relays: false,
    help: {
      text: "Sign in to Jenkins, select your name at the top right, then Security, and add a new API token. Copy it straight away: Jenkins shows it only once.",
      link: { href: "https://build.hmcts.net/", label: "Open Jenkins" }
    }
  },
  figma: {
    name: "Figma",
    initial: "F",
    desc: "Designs and prototypes on Figma (optional)",
    paste: "Figma personal access token",
    relays: false,
    help: {
      text: 'In Figma, open Settings, then Security, and generate a new personal access token. Give it four read-only scopes: "File content" (file_content:read), "File metadata" (file_metadata:read) and "File versions" (file_versions:read), which the Figma scripts read, and "Current user" (current_user:read), which is how the token is checked. Copy it straight away: Figma shows it only once.',
      link: { href: "https://www.figma.com/files/", label: "Open Figma" }
    }
  },
  claude: {
    name: "Claude",
    initial: "C",
    desc: "Your own Claude account, rather than the HMCTS AI Gateway",
    paste: "Claude token",
    relays: true,
    help: { text: "On a computer with Claude Code, run claude setup-token in a terminal, sign in, and paste the token it prints.", link: null }
  },
  // Neither is a sign-in: both are kept beside them because they may hold private context, and there is nothing to
  // connect for either, so no surface offers a row for them.
  claude_md: null,
  git_identity: null,
  // A connection, but not one the assistant signs in to or relays a code for: the person connects it in the hub's own
  // browser sign-in, and nothing waits on it, so it has a row of its own in settings (`MicrosoftRow`) rather than one of
  // these, which every rule here reads as a relayed or pasted sign-in.
  microsoft: null
} as const satisfies Record<CredentialKind, Connector | null>;

/** The kinds `CONNECTORS` words, so reading one of those needs no cast and no fallback for a kind it does not. */
export type ConnectionKind = { [K in CredentialKind]: (typeof CONNECTORS)[K] extends null ? never : K }[CredentialKind];

/**
 * A kind is a connection when it is something the person signs in to. Their CLAUDE.md and their git identity are
 * kept beside the sign-ins but are neither, so settings never shows them as one.
 */
export function isConnection(kind: CredentialKind): kind is ConnectionKind {
  return Object.hasOwn(CONNECTORS, kind) && CONNECTORS[kind] !== null;
}

/**
 * What the Azure sign-in is for, which is not the same thing on both routes: on `gateway` it is what the person's
 * agents reach Claude on, so `neededCredentials` names it and the connections banner asks for it, and calling it
 * optional there would contradict the ask. A table over the whole union, so a route added without an answer does not
 * build, and the `own-licence` wording is `CONNECTORS`'s own rather than a second copy of it.
 */
const AZURE_DESC: Readonly<Record<ModelRoute, string>> = {
  gateway: "Your HMCTS account. Your assistant uses it to reach Claude, and for pipelines and environments",
  "own-licence": CONNECTORS.azure.desc
};

/**
 * One connection in the Assistant's words, for a person on this route. The seam every surface reads `CONNECTORS`
 * through, because the table is flat and one of its entries is not: a surface reading the entry directly would word
 * Azure as optional beside an ask that needs it.
 */
export function connectorFor(kind: ConnectionKind, route: ModelRoute): Connector {
  return kind === "azure" ? { ...CONNECTORS.azure, desc: AZURE_DESC[route] } : CONNECTORS[kind];
}

/**
 * Where one sign-in stands. `checklistState` answers "login" for any sign-in a pod has relayed, whether or not one is
 * already stored, so that answer splits in three here: `finishing` is a code the person has already sent back and the
 * pod has yet to collect, `refreshing` a relayed sign-in with a credential behind it that the pod has not failed to
 * use, since `startLogin` deletes nothing, and `signing-in` one with nothing behind it. Its "waiting" splits by what
 * became of the last sign-in, so a lapsed one reads as lapsed rather than as never set up.
 */
export type ConnectionState = "connected" | "finishing" | "refreshing" | "signing-in" | "expired" | "failed" | "waiting";

/** Where one credential stands before what became of its last sign-in is read: `checklistState`'s answer. */
export type ChecklistAnswer = "stored" | "login" | "waiting";

/** A sign-in the person has to act on comes first, then whether a value is stored. */
export function checklistState(stored: boolean, login: LoginView | undefined, now: number): ChecklistAnswer {
  if (login !== undefined && login.state === "pending" && new Date(login.expiresAt).getTime() > now) {
    return "login";
  }
  return stored ? "stored" : "waiting";
}

/**
 * Each state in the Assistant's words, for its connection rows and its settings dialog: the only wording of them.
 */
export const CONNECTION_DETAILS: Record<ConnectionState, string> = {
  connected: "Connected",
  finishing: "Finishing signing in",
  refreshing: "Waiting for you to sign in again",
  "signing-in": "Waiting for you",
  expired: "Sign-in expired",
  failed: "Sign-in did not work",
  waiting: "Not connected"
};

/**
 * What each state means for the two questions every surface asks of it, as a table over the whole union rather than a
 * chain of comparisons: a state added without an answer here does not build, which is the same guarantee the wording
 * tables give. A predicate that fell through to `false` would answer "nothing to do" on every surface for a state
 * nobody had thought about, and no test over login shapes would see it.
 *
 * `lapsed` is a sign-in that worked once and has stopped, as against one nobody ever set up.
 *
 * `needsPerson` is a sign-in that is nobody's to finish but theirs: a relayed code only they can enter or paste, or
 * one that lapsed before they did. A relayed sign-in counts whether or not a credential sits behind it — a pod relays
 * a code precisely because it cannot get past this without the person, so `refreshing` is a wait on them and not a
 * renewal going on by itself. `finishing` is the one relayed sign-in that is not: they have sent the code back and
 * the pod has yet to collect it, so asking again would be asking for what they have done.
 *
 * Every surface that prompts is built on `needsPerson`, and a prompt for a state with nothing to press is the fault
 * this exists to remove rather than report. `offeredConnections` is what keeps that true: it gives the screen a row
 * for each of these, and leaves out the one lapsed sign-in with no way back.
 */
const MEANING: Record<ConnectionState, { lapsed: boolean; needsPerson: boolean }> = {
  connected: { lapsed: false, needsPerson: false },
  finishing: { lapsed: false, needsPerson: false },
  refreshing: { lapsed: false, needsPerson: true },
  "signing-in": { lapsed: false, needsPerson: true },
  expired: { lapsed: true, needsPerson: true },
  failed: { lapsed: true, needsPerson: true },
  waiting: { lapsed: false, needsPerson: false }
};

/** Every state a sign-in can be in, so a list of them is the compiler's rather than a second copy of the union. */
export const CONNECTION_STATES = Object.keys(MEANING) as ConnectionState[];

export function hasLapsed(state: ConnectionState): boolean {
  return MEANING[state].lapsed;
}

export function needsPerson(state: ConnectionState): boolean {
  return MEANING[state].needsPerson;
}

/**
 * What became of a lapsed sign-in, in words for someone who has never met a sign-in code: what happened, then what
 * to press. A stored value that has stopped working is told apart from a code that ran out or was refused, because
 * getting past the first means deleting what is saved.
 */
export function lapsedWords(name: string, stored: boolean, state: ConnectionState): string {
  if (stored) {
    return `Your saved ${name} sign-in has stopped working. Sign in again to reconnect ${name}.`;
  }
  return state === "failed"
    ? `Signing in to ${name} did not work. Get a new code to try again.`
    : `The ${name} sign-in code ran out before it was used. Get a new code to try again.`;
}

/**
 * What the getting-ready screen says on the right of a row, or `null` where the row offers a control instead of
 * saying anything — a Connect for a sign-in nobody has started, or for a lapsed one the person can paste a value for
 * or have relayed again without losing anything. `way` is how the connection is made: whether its assistant relays a
 * sign-in for it, and what the person can paste. `pressed` is whether a relayed sign-in is already on its way: the
 * person asked for one, or the assistant has yet to reach the step that relays it.
 *
 * Its words are the screen's rather than `CONNECTION_DETAILS`, which is settings': a tick where that has none, and
 * one wording for both ways a sign-in waits on the person, since what they do about it is the same either way.
 *
 * Every row of that screen reads from here, the derived model-access row as a relayed sign-in with nothing to paste,
 * so one cannot word a state the other words differently. "Not connected" above "Connecting…", about a single
 * credential, is each row calling the other a liar.
 */
export function screenDetail(state: ConnectionState, way: Pick<Connector, "relays" | "paste">, pressed: boolean): string | null {
  if (state === "connected") {
    return "✓ Connected";
  }
  if (hasLapsed(state)) {
    if (way.paste === null) {
      return CONNECTION_DETAILS[state];
    }
    // The expired login stays until the restarted pod relays a new one, so without this the row would offer Connect
    // again mid-restart, and a second press restarts the pod before it gets that far.
    return way.relays && pressed ? "Connecting…" : null;
  }
  if (needsPerson(state)) {
    return "Waiting for you";
  }
  if (state === "finishing") {
    return CONNECTION_DETAILS.finishing;
  }
  return way.relays && pressed ? "Connecting…" : null;
}

/**
 * Whether what the person can paste for this connection is a fallback to the sign-in their assistant relays, rather
 * than the way to connect it. The getting-ready screen leads with the relayed sign-in for one of these and offers the
 * box only to someone who says they already have a value: the screen is where people without Claude Code connect, and
 * a box for a token only Claude Code can make is a dead end for them.
 */
export function pasteIsFallback(connector: Connector): connector is Connector & { paste: string } {
  return connector.relays && connector.paste !== null;
}

/**
 * The statuses in which an own-licence pod has yet to reach its Claude step. It runs `claude-login` after stage 0 and
 * before it first reports running, and never again that boot, so a running assistant with no Claude credential relays
 * nothing however long the screen waits; and `awaiting_credentials` is that step having given up on relaying a link.
 */
const BEFORE_FALLBACK_SIGN_IN: readonly VirtualAgentStatus[] = ["requested", "provisioning", "cloning", "awaiting_login"];

/**
 * Whether the assistant is still on its way to relaying this connection's sign-in by itself, so its row reads
 * "Connecting…" rather than offering Connect. For a connection whose paste is a fallback, only the steps before the
 * pod's sign-in for it count, since a stopped, failed or given-up pod relays nothing. Every other connection keeps
 * the screen's reading of an assistant that is neither running nor failed.
 */
export function signInComing(connector: Connector, status: VirtualAgentStatus): boolean {
  return pasteIsFallback(connector) ? BEFORE_FALLBACK_SIGN_IN.includes(status) : status !== "running" && status !== "failed";
}

/**
 * Whether the code the person pasted is still there for the pod to collect. The column being set is not that:
 * `takePastedCode` hands over nothing once the deadline has passed and leaves the column alone.
 */
export function codeCollectable(login: LoginView | undefined, now: number): boolean {
  return login?.codeWaitingUntil != null && Date.parse(login.codeWaitingUntil) > now;
}

/** What ordering a sign-in against its credential takes: when the credential was saved, and whether one was. */
export type StoredCredential = Pick<CredentialStatus, "stored" | "updatedAt"> | undefined;

/**
 * Whether the last sign-in for a kind is over without having replaced the credential it was for, which is how the hub
 * tells a credential that works from one a pod has just failed to use.
 *
 * A sign-in is over and unsuccessful in two ways, and both count. A pod reports `expired` or `failed`. Or its code
 * simply runs out: a pod that stops before reporting leaves a `pending` row with its expiry in the past, which the
 * virtual-agent sweep marks `expired` on its next pass, and until it does, reading that row as a sign-in still in
 * flight would read the fault as fine. So the expiry is read here as well, rather than waiting on the sweep.
 *
 * The credential outlives either: `startLogin` and `failLogin` leave it alone, and a pod overwrites it only once a
 * new sign-in succeeds — the one exception being an Azure sign-in as somebody else's account, which `completeLogin`
 * deletes outright. So the two timestamps are the whole of the evidence, and the rule is that the later write is the
 * newer fact: a sign-in that ended after the credential was last saved is a pod that could not use what is stored,
 * and one that ended before the save is the failure the save is the answer to.
 *
 * It is the later *write*, not the later attempt, and the two part company in one narrow case: a pod relays a code,
 * the person pastes their own value instead, and the pod then reports that first code expired. The report is newer
 * than the save but is about an attempt older than it, so the row reads as lapsed and offers its box again. Nothing
 * better is available — the login row carries when its state was written, and `createdAt` is the first relay for
 * that kind rather than the current one — and the state recovers as soon as the pod signs in or the person pastes
 * again, so the cost is one row asking for something it already has.
 */
export function lapsedSinceStored(login: LoginView | undefined, stored: StoredCredential, now: number): boolean {
  if (login === undefined || login.state === "completed" || (login.state === "pending" && Date.parse(login.expiresAt) > now)) {
    return false;
  }
  const storedAt = stored?.stored === true ? stored.updatedAt : null;
  return storedAt === null || Date.parse(login.updatedAt) > Date.parse(storedAt);
}

export interface Connection extends Connector {
  kind: CredentialKind;
  state: ConnectionState;
  /** `state` in words, for the person to read beside the name. */
  detail: string;
  /** The account the sign-in is for, when the hub recorded one. */
  accountLabel: string | null;
  /** Whether a value is saved, which signing in again would delete; true of a lapsed sign-in as much as a working one. */
  stored: boolean;
  /**
   * Whether this is the sign-in the route's model access is read from, which is the one thing no ask may go quiet
   * about: without it the pod has no model to run and every turn fails. Carried on the row rather than asked of the
   * route again, so the rules below need no route of their own and cannot be asked with a different one.
   */
  modelCredential: boolean;
}

/**
 * A stored credential is connected only while nothing newer says otherwise. `lapsedSinceStored` is that newer thing,
 * and without it a sign-in the pod has reported dead reads as a tick on every surface — which is the state the
 * person cannot act on, because nothing they can see says anything is wrong.
 */
export function connectionState(checklist: ChecklistAnswer, login: LoginView | undefined, stored: StoredCredential, now: number): ConnectionState {
  if (checklist === "login") {
    if (codeCollectable(login, now)) {
      // Their part is done: the code they pasted is sealed for the pod to collect, and nothing is waiting on them.
      return "finishing";
    }
    // A pod relays a fresh sign-in without deleting the credential it already has, so one already stored still works
    // while the person completes it. Only a sign-in with nothing behind it is waiting on them. Either way it is a
    // wait on them: `needsPerson` is what asks that, and it answers yes to both.
    return stored?.stored === true ? "refreshing" : "signing-in";
  }
  // `startLogin` overwrites the row it relays over, so the one row is the last word on this kind, and a credential a
  // sign-in lapsed over is the one the pod could not use.
  if (stored?.stored === true && !lapsedSinceStored(login, stored, now)) {
    return "connected";
  }
  if (login === undefined || login.state === "completed") {
    return "waiting";
  }
  // A `pending` row here is one whose code ran out: `checklistState` answers "login" for as long as it is live.
  return login.state === "failed" ? "failed" : "expired";
}

/**
 * How the person's agents reach Claude, as a row of the Connections list. Named as the sign-in it stands in for is,
 * so the section reads the same on both routes, and worded by the route, because the two reach it differently.
 */
export interface ModelAccess {
  name: string;
  /** The letters the list shows in place of a logo. */
  initial: string;
  desc: string;
  state: ConnectionState;
  detail: string;
}

/**
 * The model-access row each route needs derived, and the sign-in its state is read from, or `null` for a route whose
 * model credential is a row of the list already. A table over the whole union, so a route added without an answer
 * does not build rather than quietly saying nothing about Claude.
 *
 * The name and the letters are the Claude connector's, so the row reads the same whichever route the person is on and
 * there is one copy of both.
 *
 * `behind` is the one place the hub says which credential a route's model access rests on, and both things that have
 * to know read it: the derived row's state, and `leftToSettings`, which is why a lapsed one is put in front of the
 * person on that route and not on the other.
 */
const MODEL_ACCESS: Readonly<Record<ModelRoute, { behind: ConnectionKind; row: Omit<ModelAccess, "state" | "detail"> } | null>> = {
  gateway: {
    behind: "azure",
    row: { name: CONNECTORS.claude.name, initial: CONNECTORS.claude.initial, desc: "Through the HMCTS AI Gateway, using your Azure sign-in" }
  },
  "own-licence": null
};

/** Whether this route's model access is read from this sign-in, which is `connections`' answer for each row. */
function isModelCredential(route: ModelRoute, kind: CredentialKind): boolean {
  return MODEL_ACCESS[route]?.behind === kind;
}

/**
 * One row per sign-in `data.kinds` asks for, in that order, leaving out anything that is not a sign-in. `checklist`
 * is `checklistState`, passed in so a test can stand in its own.
 *
 * `now` is given to both halves of the answer from here rather than closed over by the caller, so there is one clock
 * behind them. Two would be a row saying a code is waiting beside one saying the credential still works.
 *
 * Credentials the hub cannot read tell us nothing about any of them, so there are no rows: listing every sign-in as
 * not connected would be a row of wrong answers, and would raise a warning nobody can act on.
 */
export function connections(
  data: ConnectionsData | undefined,
  checklist: (stored: boolean, login: LoginView | undefined, now: number) => ChecklistAnswer,
  now: number
): Connection[] {
  if (data === undefined || data.unavailable !== null) {
    return [];
  }
  return data.kinds.filter(isConnection).map((kind) => {
    const status = data.statuses.find((candidate) => candidate.kind === kind);
    const login = data.logins.find((candidate) => candidate.kind === kind);
    const state = connectionState(checklist(status?.stored === true, login, now), login, status, now);
    return {
      kind,
      ...connectorFor(kind, data.route),
      state,
      detail: CONNECTION_DETAILS[state],
      accountLabel: status?.accountLabel ?? null,
      stored: status?.stored === true,
      modelCredential: isModelCredential(data.route, kind)
    };
  });
}

/**
 * The row saying how this person's agents reach Claude, where no credential of theirs is what gets them there, or
 * `null` where one is and `connections` has the row already.
 *
 * On `gateway` there is no model credential at all — the pod mints a gateway token from the owner's Azure sign-in —
 * so without this the Connections section says nothing about Claude or the gateway, which is the first thing people
 * look for in it.
 *
 * Its state is read from the row of the credential behind it rather than from the statuses again, so the two cannot
 * disagree and there is no second clock between them. No such row — which is what the hub failing to read somebody's
 * credentials leaves — means no claim here either, for the same reason `connections` lists nothing then.
 *
 * It is not a `Connection` and has no kind, so `offersConnect`, `connectionsWarning` and `signInPrompt` cannot be
 * asked about it. That is the point: the credential's own row carries the action and raises the prompt, and a second
 * prompt for one sign-in, on a row with nothing to press, is the fault `offeredConnections` exists to prevent. That
 * the other row really does raise one in every state is `leftToSettings`' half of this, which reads `behind` from the
 * same table: without it a lapsed model credential is announced by neither row, which is this row's own fault over
 * again and worse for being by design.
 */
export function modelAccess(route: ModelRoute, list: readonly Connection[]): ModelAccess | null {
  const derived = MODEL_ACCESS[route];
  if (derived === null) {
    return null;
  }
  const behind = list.find((row) => row.kind === derived.behind);
  return behind === undefined ? null : { ...derived.row, state: behind.state, detail: behind.detail };
}

/**
 * Whether the derived model-access row goes after the row at this place in the list: after the first, which is GitHub
 * on both routes, since that is where the `own-licence` route's Claude token has always been. Asked here rather than
 * by each surface, so Claude cannot come second on one screen and first on another.
 */
export function modelAccessAfter(index: number): boolean {
  return index === 0;
}

/**
 * The sign-ins the assistant makes only when the person asks for one, from the Connections section of its settings or
 * the getting-ready screen's Connect, except on the route below where one is also made at boot.
 * Azure lets it act as them with `az`, which nothing in a chat waits for, so it is in the background as a Jenkins token
 * is: nothing prompts for it, and a sign-in of it is raised as an ask only while the code they asked for is live. One
 * that lapsed is left to that section, where it says so and offers to connect again, rather than being put back in
 * front of somebody who may have changed their mind.
 *
 * On the `gateway` route it is also the model credential, so `neededCredentials` names it, the connections banner
 * asks for it, and its pod relays a code at boot whenever it has none that works without anybody asking. It stays in
 * this list for the way back: a pod relays one code per boot, and once that code is over, or never reached the
 * person, a fresh one comes only from asking, which is what Connect does.
 */
export const ON_REQUEST: readonly CredentialKind[] = ["azure"];

/** Whether the assistant signs in to `kind` again only when the person asks it to. */
export function signsInOnRequest(kind: CredentialKind): boolean {
  return ON_REQUEST.includes(kind);
}

/**
 * The sign-ins a pod makes once as it boots and never again: GitHub in stage 0, before the workspace is cloned, and
 * Claude on the own-licence route, before the pod first reports running. A pod past that step relays no code for
 * either however long the screen waits.
 */
const AT_BOOT_ONLY: readonly CredentialKind[] = ["github", "claude"];

/**
 * Whether connecting `kind` has to restart the assistant, through `reconnectSignIn`, for a code to come: a sign-in
 * made on request, or one made only at boot. A Connect for one is shown only while `signInComing` says the assistant
 * is not already on its way to relaying it, which reads "Connecting…" instead.
 */
export function connectRestarts(kind: CredentialKind): boolean {
  return signsInOnRequest(kind) || AT_BOOT_ONLY.includes(kind);
}

/**
 * Whether a lapsed sign-in of this row's kind is left to the settings section rather than put back in front of the
 * person. One made on request is: nothing in a chat waits for `az`, so a lapsed one says so in settings and offers to
 * connect again rather than nagging somebody who may have changed their mind.
 *
 * The route's model credential never is, however it is signed in to. Being stored is what silences every other
 * surface — `onboarded` is true, `connectionsAsk` answers `done` and `chatGate` opens — while a pod that cannot use
 * it has no model at all and fails every turn, and no pod re-relays this before it next starts. So leaving it to
 * settings is leaving it to a row inside a dialog nobody has a reason to open, which is the invisibility the
 * model-access row exists to end rather than to inherit.
 */
function leftToSettings(row: Pick<Connection, "kind" | "modelCredential">): boolean {
  return signsInOnRequest(row.kind) && !row.modelCredential;
}

/** Whether a sign-in in this state is one the Assistant asks the person about, rather than leaving it to settings. */
function asksAbout(row: Pick<Connection, "kind" | "state" | "modelCredential">): boolean {
  return needsPerson(row.state) && !(leftToSettings(row) && hasLapsed(row.state));
}

/**
 * Whether the settings row offers to connect this sign-in: one made on request that is not connected and is not
 * waiting on a code already. The connect restarts the assistant so its pod relays the sign-in, and a code that is live
 * is already the thing to do.
 *
 * A connected GitHub is not offered one, even though a token granted before the hub asked for the `project` scope
 * works for everything but the Project search: a "Sign in again" beside "Connected" reads as something wrong for
 * everyone else. The Project search offers it instead, at the one place that scope is missed (see `lookups`).
 */
export function offersConnect(row: Pick<Connection, "kind" | "state">): boolean {
  if (row.kind === "github") {
    return row.state === "waiting" || hasLapsed(row.state);
  }
  if (!restartsToSignIn(row.kind)) {
    return false;
  }
  // A lapsed sign-in is offered again for every kind the pod relays. One never started is offered only for a kind made
  // on request: the others ask for themselves when the pod boots.
  return hasLapsed(row.state) || (signsInOnRequest(row.kind) && row.state === "waiting");
}

/**
 * Whether the only way to this kind's sign-in is the assistant relaying one: one made on request, or a kind with
 * nothing to paste that its pod relays, like Atlassian. Without the second, a lapsed Atlassian sign-in showed its
 * state and no button, because it is relayed at boot rather than on request and so was never offered Connect.
 */
function restartsToSignIn(kind: CredentialKind): boolean {
  return signsInOnRequest(kind) || (isConnection(kind) && CONNECTORS[kind].paste === null && CONNECTORS[kind].relays);
}

/** What a connection held back by `awaitsGithub` says in place of its controls. */
export const GITHUB_FIRST = "Connect GitHub first";

/**
 * Whether a connection's controls wait for GitHub. A pod gets no further than a workspace clone the hmcts organisation
 * refuses, so a connected GitHub is the hub's word that the person belongs there; until then nothing else is worth
 * connecting. GitHub itself never waits, and nothing does where the list has no GitHub row to connect first, since
 * "connect GitHub first" with no GitHub to connect is a dead end.
 *
 * The keys are the list's own — a credential kind, or `microsoft` — so any surface's rows can be asked.
 */
export function awaitsGithub(key: string, list: readonly Pick<Connection, "kind" | "state">[]): boolean {
  if (key === "github") {
    return false;
  }
  const github = list.find((row) => row.kind === "github");
  return github !== undefined && github.state !== "connected";
}

/**
 * The one optional connection the Assistant offers unasked. A Jenkins API token is an engineer's thing, and the
 * place for it is the hub's own credentials page rather than in front of somebody who came to start a chat.
 */
export const OFFERED_OPTIONAL: readonly CredentialKind[] = ["atlassian"];

/** One row of the getting-ready screen: the kind, and the Assistant's words for it. */
export interface OfferedConnection {
  kind: ConnectionKind;
  connector: Connector;
}

/**
 * Whether a sign-in of this kind that is over and unsuccessful has a way back the hub will take.
 *
 * A kind with nothing to paste always has one. Its assistant is the only way in, so it relays, and `reconnectSignIn`
 * takes every kind that relays — `CONNECTORS`'s own test, "should mark a connection as relayed when the hub lets its
 * owner ask to sign in to it again", pins `relays` to `SIGN_IN_KINDS`, which is why this can read `CONNECTORS`
 * rather than importing the server module that owns that list. It restarts the pod so it relays a fresh code. A kind
 * the person can paste has a way back only for a credential their assistant uses, whether that is a new value or, for
 * one its pod relays as well, the same restart, because `saveCredential` and `reconnectSignIn` are route-aware — both refuse Claude for somebody whose agents do not run
 * on their own licence. So a lapsed Claude sign-in relayed to a gateway-route person has no way back at all:
 * the only control for it is a box whose save is refused, and nothing ever clears the login row, since `startLogin`
 * overwrites only on a new relay and the two states that end one need a pod's report.
 *
 * That is the one state an ask must never name — an ask it cannot satisfy and cannot dismiss — so it is left off the
 * screen as well, and the two cannot drift because this is the only place the question is asked.
 */
export function canSignInAgain(kind: CredentialKind, uses: readonly CredentialKind[]): boolean {
  return isConnection(kind) && (CONNECTORS[kind].paste === null || uses.includes(kind));
}

/**
 * The connections the getting-ready screen lists, and the set the banner that opens it names from: every one the
 * assistant needs, every one its pod has asked the person for and not finished, and the optional one it offers
 * unasked. Needed first, so the ask reads in the order the banner names it in, and each kind once however many of the
 * three it is.
 *
 * Every live sign-in is here whatever kind it is for, and not only the ones some list expected. A pod relays a
 * sign-in through `startLogin`, which takes any `CredentialKind` — `claude` is reachable today and is in neither
 * `neededCredentials` nor `OPTIONAL_CREDENTIALS` — so a live sign-in this left out would be an ask with nothing to
 * act on: the bar sitting at 55% under "Waiting for you to connect your accounts…", every row shown reading as
 * connected, and no way to clear it. Which kinds a pod relays today is decided in another repo, and this must not
 * depend on that answer. Completing one never goes through a credential the hub has to accept on their behalf — the
 * code goes back to the pod — so there is always something to do about it.
 *
 * One that is over is here only while `canSignInAgain`, which is the other half of the same rule: the row is what the
 * ask points at, so a kind with no way back belongs on neither. Nor is one made `ON_REQUEST`, whose way back is in
 * settings. Over is `now`'s to decide and not only the pod's,
 * because a code that ran out is over whether or not its pod lived long enough to say so.
 */
export function offeredConnections(
  assistant: {
    modelRoute: ModelRoute;
    needed: readonly CredentialKind[];
    optional: readonly CredentialKind[];
    logins: readonly LoginView[];
  },
  now: number
): OfferedConnection[] {
  const uses = [...assistant.needed, ...assistant.optional];
  const live = (login: LoginView) => login.state === "pending" && Date.parse(login.expiresAt) > now;
  const asked = assistant.logins
    .filter((login) => live(login) || (login.state !== "completed" && !signsInOnRequest(login.kind) && canSignInAgain(login.kind, uses)))
    .map((login) => login.kind);
  const unasked = assistant.optional.filter((kind) => OFFERED_OPTIONAL.includes(kind));
  const rows: OfferedConnection[] = [];
  for (const kind of [...assistant.needed, ...asked, ...unasked]) {
    if (isConnection(kind) && !rows.some((row) => row.kind === kind)) {
      rows.push({ kind, connector: connectorFor(kind, assistant.modelRoute) });
    }
  }
  return rows;
}

/**
 * What the getting-ready screen says beside its held-back Start button: the needed connections still missing, by
 * name, so the person knows what is between them and their chats rather than being told only that something is.
 *
 * The button is held by the server's word that the person has not onboarded, and `stored` is the page's list of what
 * is saved, which can arrive first. When that list already has everything, the gap is the hub catching up, so the line
 * says so rather than asking for a connection the person has made.
 */
export function stillNeededLine(needed: readonly CredentialKind[], stored: ReadonlySet<CredentialKind>): string {
  const names = needed.filter((kind) => !stored.has(kind)).map((kind) => CONNECTORS[kind]?.name ?? kind);
  return names.length === 0 ? "Checking your sign-ins. This takes a moment." : `Connect ${inWords(names)} to start.`;
}

/** "A", "A and B", "A, B and C". */
export function inWords(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export interface ConnectionsPrompt {
  /** The banner's accessible name, so which of the two it is does not depend on reading the sentence. */
  label: string;
  message: string;
  /** What the button that opens the getting-ready screen is called. */
  action: string;
}

/**
 * What every surface says when `credentialBackend` answers unavailable: a deployment that keeps no credentials at all
 * — a preview, sign-in turned off, a vault setting that is wrong — rather than a passing fault. So it says that nothing
 * can be connected, that this is not the person's accounts, and who can do something about it. The backend's own
 * reason is for whoever runs the deployment, and is shown beside this as a detail rather than as the message.
 */
export const NO_CONNECTIONS = {
  title: "Connections are not set up here",
  short: "This copy of CFT Workspace has nowhere to keep sign-ins, so nothing can be connected here.",
  body:
    "This copy of CFT Workspace has nowhere to keep sign-ins, so you cannot connect GitHub, Azure, Claude or anything else here, and your assistant cannot use them. " +
    "This is how this copy is set up, not a problem with your accounts. If you expected to connect here, tell the people who run it.",
  detail: (reason: string) => `Technical detail: ${reason}.`
} as const;

/**
 * What the Assistant's connections banner says, or `null` when it has nothing to say. Which of the three it is is
 * `connectionsAsk`'s answer, from every credential the hub holds; this only words it, from the statuses the
 * connections screen was given.
 *
 * A `connect` names the connections rather than counting them: "two connections" tells nobody what to go and get.
 * Anything with no wording of its own is named by its kind, so a credential added to a route before this list gets a
 * row still reads as something rather than disappearing from the ask. And when there is nothing to name it asks in
 * general rather than going quiet.
 *
 * An `unknown` is the opposite message, and the one thing it must never read as is the first: `credentialBackend`
 * answers unavailable only for a deployment that keeps no credentials at all, so there is nothing the person could
 * connect and nothing for them to do but tell whoever runs it. `NO_CONNECTIONS` is that, in their words.
 */
export function connectionsPrompt(ask: ConnectionsAsk, needed: readonly CredentialKind[], stored: ReadonlySet<CredentialKind>): ConnectionsPrompt | null {
  if (ask === "done") {
    return null;
  }
  if (ask === "unknown") {
    return { label: NO_CONNECTIONS.title, message: NO_CONNECTIONS.short, action: "Show details" };
  }
  const names = needed.filter((kind) => !stored.has(kind)).map((kind) => CONNECTORS[kind]?.name ?? kind);
  return {
    label: "Connect your accounts",
    message: `Your assistant needs ${names.length === 0 ? "you to connect your accounts" : inWords(names)} before it can work for you.`,
    action: "Connect accounts"
  };
}

/**
 * The sign-ins the cog prompts about when the person has never set one up. Model access is left out: the connections
 * banner asks for it for as long as it is missing, which is as long as this would. A Jenkins token and an Azure
 * sign-in are nobody's requirement, and never setting Atlassian up is a choice — a badge nobody can ever clear
 * teaches people to ignore the one that matters.
 */
export const PROMPTED_WHEN_MISSING: readonly CredentialKind[] = ["github"];

/**
 * Whether a row is worth the person's attention.
 *
 * Anything their assistant has asked them for and they have not finished, whatever kind it is. Being stored is what
 * silences the connections banner, so a stored credential whose sign-in has since lapsed is a state no other surface
 * says anything about — which is exactly the one the badge is for, and leaving a kind out of it by name is how
 * Claude and Jenkins came to have no badge at all once their value was stored.
 *
 * `asksAbout` and nothing wider, so the badge cannot point at a prompt that is not raised: the cog says to close the
 * dialog and look above the chats, and `signInPrompt` is what is there. A `finishing` sign-in raises neither, and
 * nor does a lapsed one `leftToSettings`.
 */
function needsAttention(row: Connection): boolean {
  return asksAbout(row) || (PROMPTED_WHEN_MISSING.includes(row.kind) && row.state === "waiting");
}

/**
 * The prompt the cog carries, or `null` when nothing needs the person. It names the sign-ins rather than saying the
 * Assistant is broken, because none of these stops someone chatting and Atlassian is optional besides.
 */
export function connectionsWarning(list: readonly Connection[]): string | null {
  const names = list.filter(needsAttention).map((row) => row.name);
  if (names.length === 0) {
    return null;
  }
  return `${inWords(names)} ${names.length === 1 ? "needs" : "need"} you to sign in`;
}

/**
 * What the Assistant says about a sign-in its pod is holding for the person, or `null` when it is holding none.
 *
 * Read from the sign-ins rather than from how far the assistant has got, because the assistant does not stay stopped
 * for this: `failLogin` takes it out of `awaiting_login` as the last code dies, so by the time the codes have run out
 * the only record of the ask is the login row. A surface keyed to the status has nothing left to show.
 *
 * Every kind on the list is named, needed or optional, because what the person has to do is the same for all of them
 * and the banner is the one thing that says a code is waiting. `offeredConnections` is what the list comes from, and
 * so is what keeps a sign-in with no way back off it. `connectionsPrompt`'s `connect` covers a needed credential
 * never stored at all, so this is only consulted once that has nothing to ask.
 *
 * A live code and a lapsed sign-in are worded apart, because they are different things to do — type this, or ask for
 * another — and because a message that read the same for both would be read out once and then not again when the
 * thing to do changed.
 */
export function signInPrompt(list: readonly Connection[]): ConnectionsPrompt | null {
  const asking = list.filter((row) => asksAbout(row));
  if (asking.length === 0) {
    return null;
  }
  const names = inWords(asking.map((row) => row.name));
  return {
    label: "Sign in",
    message: asking.some((row) => !hasLapsed(row.state))
      ? `Your assistant is waiting for you to sign in to ${names}.`
      : `Signing in to ${names} did not finish. Get a new code to connect ${asking.length === 1 ? "it" : "them"}.`,
    action: "Show the sign-in"
  };
}

/**
 * The person's Microsoft 365 connection as settings shows it, or `null` where the hub cannot read their credentials and
 * so does not know. A row of its own rather than a `Connection`: it is made in the hub's own browser sign-in, not
 * relayed by a pod or pasted, and nothing waits on it, so none of the rules above about asking apply.
 */
export interface MicrosoftConnection {
  stored: boolean;
  accountLabel: string | null;
  /**
   * Whether the viewer may connect Microsoft 365 (`canConnectMicrosoft`), and so is offered Connect. A connection that
   * is stored keeps its Disconnect whatever this says.
   */
  connectable: boolean;
  /** Where Connect posts: the hub's connect sign-in. */
  connectPath: string;
  /** Where the connect sign-in returns to: this section. */
  returnTo: string;
}

/**
 * `viewerRoute` is the viewer's own route rather than `data.route`, the assistant's: the connection is theirs and is
 * judged on their sign-in. Without one nothing says they may connect, so Connect is not offered.
 */
export function microsoftConnection(data: ConnectionsData | undefined, viewerRoute: ModelRoute | undefined): MicrosoftConnection | null {
  if (data === undefined || data.unavailable !== null) {
    return null;
  }
  const status = data.statuses.find((candidate) => candidate.kind === "microsoft");
  return {
    stored: status?.stored === true,
    accountLabel: status?.accountLabel ?? null,
    connectable: viewerRoute !== undefined && canConnectMicrosoft(viewerRoute),
    connectPath: CONNECT_PATH,
    returnTo: assistantSettingsPath("connections")
  };
}

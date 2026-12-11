import { POD_JOB_HANDLERS } from "./assistant/pod-job-handlers.ts";
import { MAX_POD_JOB_KIND, POD_JOB_KIND_RE } from "./wire.ts";

/**
 * What this build of the client understands of the hub's optional wire fields, reported on every register, and on every
 * pod status report, so the hub can leave out a field this build would ignore. See the
 * Client features section of `docs/agent-api.md`.
 *
 * The hub and the clients talking to it are released separately, and a field a client has never heard of is not an
 * error it reports: it is dropped on the floor, and the person who caused the hub to send it reads that as success.
 * A hand-maintained list is the whole mechanism — nothing is derived from the package version, which the release
 * workflow sets from the npm feed at publish time and so says nothing about what the code in a build can do.
 */

/**
 * Every feature name the hub and this client have agreed on, whether or not this build claims it. Mirrored by
 * `ClientFeature` in the service's `src/agents/client-features.ts`, which gates on the same names and cannot import
 * from here; keep the two in step, so a name only one side knows is a type error on that side.
 */
export type ClientFeature =
  | "attachments"
  | "deck-build"
  | "docmosis-library"
  | "files"
  | "github-lookups"
  | "item-templates"
  | "items"
  | "jira-epic-paging"
  | "jira-lookups"
  | "lookups"
  | "memory-anon"
  | "model-alias"
  | "morning-briefing"
  | "plain-prompt"
  | "slides-always-on"
  | "stop"
  | "welsh"
  | "welsh-review"
  | "welsh-setup";

/**
 * What this build claims. A name belongs here only once this client reads the field it names, and in the same change
 * that makes it read it: claiming a field it ignores is exactly the silence this list exists to prevent, and claiming
 * nothing while reading a field is the trap the other way round, since a hub that then gates on it drops a field this
 * build would have acted on.
 *
 * **Adding a name here means changing `features.test.ts` too**, and it will tell you which part. This line and the
 * `ClientFeature` union above are what every such change edits, so two branches adding a feature conflict on them,
 * and a resolution taking either side drops the other's name with nothing to notice: a shorter array of the same type
 * still typechecks. That test is what turns a lost name into a failure.
 *
 * `attachments` is claimed because `parseAssistantFrame` carries `raw.attachments` and the bridge fetches each file to
 * disk before it delivers the message.
 *
 * `stop` is claimed because the assistant supervisor acts on the sessions stream's `interrupt` frame, sending `Escape`
 * to the conversation's pane. The hub gates the stop on this claim, so a build that did not claim it offers the person
 * no stop control at all rather than one that does nothing.
 *
 * `files` is claimed because the assistant supervisor reports what its uploads directory holds and acts on the
 * sessions stream's `delete_uploads` frame. The hub gates both on this claim, so a build that did not claim it is
 * told plainly in the settings that it cannot report or delete, rather than shown an empty disk.
 *
 * `lookups` is claimed because the assistant supervisor answers the sessions stream's `lookup` frame, searching the
 * owner's Jira or Confluence with twg. The hub gates on it, answering `unsupported` to a pod that did not claim it.
 *
 * `github-lookups` is claimed because the assistant supervisor also answers a `lookup` frame of kind `github_repo`
 * or `github_project`, searching the owner's GitHub repositories or Projects with gh. A build that claims only
 * `lookups` would drop such a frame as one it does not know, so the hub gates the GitHub kinds on this name.
 *
 * `items` is claimed because this build reads every one of a conversation's documents: the frame's `artefacts`,
 * `artefact get|put|remove --id`, and an export's `document_id`, which its export commands read that document by. A
 * build without it reads only the primary document, so the hub refuses a second document, or a ticket or Confluence
 * page, and an export of anything but the primary, for a pod that did not claim it.
 *
 * `item-templates` is claimed because this build reads every one of a conversation's decks, Docmosis templates and Notify
 * templates (the frame's `decks`, `docmosis_templates` and `notify_templates`, the CLI's `--id` and `new`) and takes
 * `item` and `item_id` in the `docmosis.load` and `notify.pull` jobs. A build without it reads only the primary of each,
 * so the hub refuses a second one, or a job aimed at another, for a pod that did not claim it.
 *
 * `welsh` is claimed because the assistant supervisor answers the sessions stream's `welsh` frame, running
 * the welsh plugin's `scripts/welsh` for the CFT Workspace's Welsh page. The hub gates on it, answering `unsupported`
 * to a pod that did not claim it.
 *
 * `welsh-review` is claimed because the assistant supervisor also runs the `welsh` frame's `request` and
 * `keep_english` kinds: the Welsh Language Unit's spreadsheet of only the strings a BA ticked, and a draft pull
 * request keeping what they left out in English. A build that claims only `welsh` ignores those two, so the hub gates
 * them on this name and answers `unsupported`, which the page reads as "needs an update", rather than a job that
 * times out.
 *
 * `welsh-setup` is claimed because the assistant supervisor also runs the `welsh` frame's `setup_check` and `setup`
 * kinds, which read every upload named in `file_ids`, under the names in `file_names`, and set a service up for Welsh
 * from them, and its `review_list` and `review_apply` kinds, which list and settle the catalogue's rows awaiting review.
 * The hub gates all four on this name, as it does `welsh-review`'s.
 *
 * `deck-build` is claimed because the assistant supervisor answers the sessions stream's `deck_build` frame, building
 * one version of a conversation's deck with the slides plugin's `scripts/slides build` and uploading the .pptx. The hub
 * gates on it, answering `unsupported` to a pod that did not claim it, which the slides panel words as needing an update.
 *
 * `docmosis-library` is claimed because the assistant supervisor answers the sessions stream's `docmosis_index`
 * frame, reading the template library's index from GitHub's REST API with the owner's own `gh` token and answering
 * it as tuples (`assistant/docmosis-library.ts`). The hub gates on it, answering the library's status with
 * `unsupported` for a pod that did not claim it, which the template library words as needing an update.
 *
 * `jira-lookups` is claimed because the assistant supervisor answers a `lookup` frame of kind `jira_epic` or `jira_issue`,
 * reading the issue (and an epic's stories) with `twg` as the owner. A client that claims only `lookups` drops a frame of
 * a kind it does not know, so the hub answers those two kinds `unsupported` for a pod that has not claimed this.
 *
 * `jira-epic-paging` is claimed because a `jira_epic` `lookup` frame may carry `after`, a resume token, and the supervisor
 * then answers the page of stories that follows it, with `next` when more remain. The hub asks for a further page only
 * of a pod that claims this, so an older client keeps answering the first page alone.
 *
 * `memory-anon` is claimed because the assistant supervisor reads its own container's memory cgroup and reports it,
 * including `anon_bytes` from `memory.stat`, which the hub's memory route requires and computes its low-memory
 * warning from. This is the name the current hub gates the Assistant section's size on, so that it can tell a pod that cannot
 * report apart from one that has not reported yet rather than showing either as using none.
 *
 * `model-alias` is claimed because the assistant supervisor starts a session with `--model` from the wake's `model`,
 * the bridge types `/model` into the pane when a message's frame names another, and `parseModel` here takes the hub's
 * bare family alias, `sonnet` or `opus`, and hands it to both unchanged. No write is gated on it: the person's model
 * setting is theirs to save whenever they like. What reads it is the Assistant section's model choice, which says their choice
 * waits for the assistant's next start when its pod's own session did not claim it.
 *
 * `morning-briefing` is claimed because this build carries the m365 plugin's `morning-briefing` skill and loads the
 * m365 plugin into every conversation session whatever `AGENT_HUB_PLUGINS` names (`ALWAYS_ON_PLUGINS`). The hub offers
 * Morning briefing in the Assistant's sidebar only to a pod that claimed it, since the chat it starts runs
 * `/m365:morning-briefing`. A claim rather than the pod's reported skills, because the pod's main session is not given
 * the bundled plugins and reports none of their skills, and a pod may have no conversation session yet.
 *
 * `plain-prompt` is claimed because the bridge delivers the owner's message to a conversation's session as their own
 * prompt, with the frame's context in a block before it, rather than in an envelope. Read from the conversation's own
 * agent, since a session keeps the bridge it started with: the chat says its assistant needs a restart while its
 * session runs on a client that has not claimed it.
 *
 * `slides-always-on` is claimed because this build loads the slides plugin on every pod (`ALWAYS_ON_PLUGINS`) whatever
 * `AGENT_HUB_PLUGINS` names, and builds a deck without checking that it was ticked. A pod on an older build has the
 * slides tools only when its `AGENT_HUB_PLUGINS` named `slides` as it started, so the hub answers a deck build for one
 * that did not with `restart_needed` rather than send it a frame it would refuse.
 */
export const CLIENT_FEATURES: readonly ClientFeature[] = [
  "attachments",
  "deck-build",
  "docmosis-library",
  "files",
  "github-lookups",
  "item-templates",
  "items",
  "jira-epic-paging",
  "jira-lookups",
  "lookups",
  "memory-anon",
  "model-alias",
  "morning-briefing",
  "plain-prompt",
  "slides-always-on",
  "stop",
  "welsh",
  "welsh-review",
  "welsh-setup"
];

/** Whether `claim`, as untrusted as any stored or answered value, names exactly `names`, in any order. */
export function sameFeatures(claim: unknown, names: readonly string[] = CLIENT_FEATURES): boolean {
  return Array.isArray(claim) && claim.length === names.length && names.every((name) => claim.includes(name));
}

/**
 * The claim for each pod-job handler, `pod-job:<kind>`, sorted: one per kind this build can run and no other, so the
 * hub never sends a kind with nothing here to answer it. Not part of `CLIENT_FEATURES`, which is a fixed list a test
 * spells out; these follow `POD_JOB_HANDLERS` instead.
 */
export function podJobFeatures(handlers: readonly { kind: string }[]): string[] {
  const kinds = new Set<string>();
  for (const { kind } of handlers) {
    if (kind.length > MAX_POD_JOB_KIND || !POD_JOB_KIND_RE.test(kind) || kinds.has(kind)) {
      throw new Error(`pod job handler ${JSON.stringify(kind)} is not a kind the hub accepts, or is there twice`);
    }
    kinds.add(kind);
  }
  return [...kinds].map((kind) => `pod-job:${kind}`).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * What a pod reports on `POST /api/virtual/{id}/status`: `CLIENT_FEATURES` and a claim for each pod-job handler. A
 * session's registration claims `CLIENT_FEATURES` alone, since only the pod's supervisor runs pod jobs and the hub
 * gates them on the pod's own claim.
 */
export function claimedFeatures(handlers: readonly { kind: string }[] = POD_JOB_HANDLERS): string[] {
  return [...CLIENT_FEATURES, ...podJobFeatures(handlers)];
}

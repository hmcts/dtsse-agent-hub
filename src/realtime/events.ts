/**
 * What crosses between pods on the `hub_events` channel, and between the listener and every open stream in a pod.
 *
 * Payloads carry ids only: a NOTIFY payload is capped at 8000 bytes, and a subscriber that needs the message reads
 * it with its own access check rather than trusting what arrived on the wire.
 */

export const HUB_CHANNEL = "hub_events";

export type AgentStatus = "busy" | "idle" | "offline";

type DeliveredState = "delivered" | "expired";

export type HubEvent =
  | { type: "post"; message_id: string }
  | { type: "direct"; message_id: string; target_agent_id: string | null; author_agent_id: string | null }
  /**
   * A post tagged `agent_id`, so that agent's stream sends it the post beside its direct messages. One event per
   * tagged agent, named by the agent rather than by the post, because that is what an agent stream matches on: a
   * post has no single target to put in a `direct`, and a payload carrying the whole list would have every stream
   * search it. The `post` event goes out beside these, since the post is on its topics for everyone as well.
   */
  | { type: "tagged_post"; message_id: string; agent_id: string }
  /**
   * `owner_oid`'s agent changed status. `local_conversation_id` is the listed chat with no pod whose current session
   * it is, so the sidebar can recolour that chat's mark without a read per event; null for every other agent
   * (`localConversationSql`). `client_features` is present whenever the agent's claim was written, by a registration
   * or a heartbeat that reported one, and is the claim as stored, `null` for a client that claimed nothing; a page
   * showing what the client claims takes it from here rather than reading the agent again. A claim is at most 50 short
   * names, well inside the NOTIFY payload's 8000 bytes.
   */
  | {
      type: "agent_status";
      agent_id: string;
      owner_oid: string;
      status: AgentStatus;
      local_conversation_id: string | null;
      client_features?: string[] | null;
    }
  /** The skills `owner_oid`'s agent reported changed. Never carries the list, which only some viewers may see. */
  | { type: "agent_skills"; agent_id: string; owner_oid: string }
  /**
   * `owner_oid`'s agent asked a question, or one of its questions was answered. Carries neither, only the agent, so
   * a page re-reads it under its own rule — the same shape as `agent_skills`, and for the same reason.
   */
  | { type: "agent_question"; agent_id: string; owner_oid: string }
  /** A direct message's delivery to its target agent left `queued`, so a UI thread showing it can update. */
  | { type: "delivery"; message_id: string; agent_id: string; state: DeliveredState }
  /** New entries in an agent's transcript, the newest `last_id`, so a UI showing its conversation can read them. */
  | { type: "transcript"; agent_id: string; owner_oid: string; last_id: string }
  /** `owner_oid`'s stored credential of `kind` was saved or deleted. Never carries the value. */
  | { type: "credential"; owner_oid: string; kind: string }
  /** `owner_oid`'s virtual agent changed: what they asked for, its status, its logins or its linked agent. */
  | { type: "virtual_agent"; virtual_agent_id: string; owner_oid: string }
  /**
   * `owner_oid`'s assistant conversation changed: created, renamed, deleted, its product, its artefact, its session or
   * a wake. `virtual_agent_id` is the assistant's, so its pod's sessions stream hears of wakes and deletions; null for
   * a conversation that is a person's own local session, which has no pod. The owner's open tabs are the subscriber
   * either way — `src/realtime/ui-stream.ts` selects this frame on `owner_oid` — so a null is a frame with a reader
   * rather than one with nowhere to go, and the sessions stream drops it by comparing against a real id.
   */
  | { type: "assistant_conversation"; conversation_id: string; virtual_agent_id: string | null; owner_oid: string }
  /**
   * The person stopped the answer their conversation was working on, so its pod should interrupt the session.
   *
   * Its own type rather than an `assistant_conversation`, because it is the one assistant event that is an instruction
   * and not a change to re-read: a subscriber acts on it once, where every `assistant_conversation` re-reads the row
   * and would therefore need the stop persisted as pending and cleared again. A NOTIFY lost while the listener was
   * down is the right thing to lose — the turn it would have ended is long over, and a stop that fired on the
   * `resync` replay would interrupt whatever the session had moved on to.
   */
  | { type: "assistant_stop"; conversation_id: string; virtual_agent_id: string; owner_oid: string }
  /**
   * The owner asked for files on `virtual_agent_id`'s own volume to be deleted, so its pod should go and delete them.
   *
   * Carries the assistant rather than a conversation, because one request can cover every conversation at once and
   * the stream re-reads the outstanding ones anyway. That it re-reads is the difference from `assistant_stop`: the
   * request is a row, so a NOTIFY lost while the listener was down costs nothing and the `resync` replay is wanted.
   */
  | { type: "assistant_uploads"; virtual_agent_id: string; owner_oid: string }
  /**
   * The owner searched their Jira or Confluence, so `virtual_agent_id`'s pod should run the lookup and answer it. An
   * instruction like `assistant_stop`, sent once: a search lost while the listener was down is one nobody is still
   * typing for, so a `resync` does not replay it.
   */
  | { type: "assistant_lookup"; lookup_id: string; virtual_agent_id: string; owner_oid: string }
  /** The pod answered the lookup, so the request waiting for it can read the answer. */
  | { type: "assistant_lookup_answered"; lookup_id: string; virtual_agent_id: string; owner_oid: string }
  /**
   * The owner started a Welsh translation job, so `virtual_agent_id`'s pod should run it and answer it. Sent once, as
   * `assistant_lookup` is: a job lost while the listener was down times out, and the person starts it again.
   */
  | { type: "assistant_welsh"; job_id: string; virtual_agent_id: string; owner_oid: string }
  /** The pod answered the job, so a request waiting for it can read the answer. */
  | { type: "assistant_welsh_answered"; job_id: string; virtual_agent_id: string; owner_oid: string }
  /**
   * The owner asked for an older version of a conversation's deck to be built, so `virtual_agent_id`'s pod should build
   * it. Sent once, as `assistant_welsh` is: a build lost while the listener was down times out, and the person asks again.
   */
  | { type: "assistant_deck_build"; job_id: string; virtual_agent_id: string; owner_oid: string }
  /**
   * The owner asked for a pod job, so `virtual_agent_id`'s pod should run it. A job this misses, while the listener
   * was down or before the pod's stream opened, is sent on the next `resync` or connect, which replay every pending one.
   */
  | { type: "assistant_pod_job_requested"; job_id: string; virtual_agent_id: string; owner_oid: string }
  /**
   * A pod job of `owner_oid`'s finished, so the panel waiting on it can read it back. Ids only: the result is read
   * under `canReadPodJob`.
   */
  | { type: "assistant_pod_job"; job_id: string; conversation_id: string; owner_oid: string }
  /**
   * The owner's template library needs checking, so `virtual_agent_id`'s pod should read its index from GitHub and
   * answer. Sent once, as `assistant_deck_build` is: a check lost while the listener was down counts as lost after two
   * minutes, and the next opening of the library asks again. Never sent to a browser.
   */
  | { type: "assistant_docmosis_index"; request_id: string; virtual_agent_id: string; owner_oid: string }
  /** The pod answered a check of `owner_oid`'s template library, so their open tabs read its status again. */
  | { type: "assistant_docmosis_library"; owner_oid: string }
  /** `owner_oid`'s Bulk Scan forms changed: one was added, saved, signed off or deleted, so their sidebar lists them again. */
  | { type: "bulk_scan_spec"; owner_oid: string }
  /**
   * Something of a prototype feedback project changed: a thread, a comment, a recording, or the project itself, its
   * links or its team. `link_id` is the link it came through, null for a change to the project. Ids only, as every
   * event: who may see the change is a project rule, which a subscriber applies when it re-reads.
   */
  | { type: "feedback"; project_id: string; link_id: string | null }
  /**
   * A feedback comment named `person_oids` with `@`, so their open tabs read their mentions again. Apart from
   * `feedback`, which goes to the project's team: a reviewer named on a link is not on it.
   */
  | { type: "feedback_mention"; person_oids: string[] }
  /**
   * A visual regression verification changed: it was made, renamed, reconfigured, archived, or its team changed. Ids
   * only: who may see it is the verification's rule, which a subscriber applies when it re-reads. `removed_oids` are
   * the people the change took off its team, whom the rule no longer covers but whose sidebars still hold it.
   */
  | { type: "visual_regression"; verification_id: string; removed_oids: string[] }
  /**
   * Published in-process only, when the listener reconnects. NOTIFYs sent while it was disconnected are lost, so
   * every stream re-reads its queued deliveries.
   */
  | { type: "resync" };

export type NotifiedEvent = Exclude<HubEvent, { type: "resync" }>;

export function encodeEvent(event: NotifiedEvent): string {
  return JSON.stringify(event);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isOptionalId(value: unknown): value is string | null {
  return value === null || isId(value);
}

// Read as the store wrote it: a list of names, which a subscriber only compares against the feature it needs.
function isClaim(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string");
}

const STATUSES: readonly string[] = ["busy", "idle", "offline"];
const DELIVERED_STATES: readonly string[] = ["delivered", "expired"];

/** The event a NOTIFY payload carries, or `undefined` for anything this version does not understand. */
export function decodeEvent(payload: string | undefined): NotifiedEvent | undefined {
  if (payload === undefined) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const event = value as Record<string, unknown>;
  switch (event.type) {
    case "post":
      return isId(event.message_id) ? { type: "post", message_id: event.message_id } : undefined;
    case "direct":
      return isId(event.message_id) && isOptionalId(event.target_agent_id) && isOptionalId(event.author_agent_id)
        ? { type: "direct", message_id: event.message_id, target_agent_id: event.target_agent_id, author_agent_id: event.author_agent_id }
        : undefined;
    case "tagged_post":
      return isId(event.message_id) && isId(event.agent_id) ? { type: "tagged_post", message_id: event.message_id, agent_id: event.agent_id } : undefined;
    // A missing `local_conversation_id` reads as null, so a status from a pod still on the previous version is kept.
    case "agent_status":
      return isId(event.agent_id) &&
        isId(event.owner_oid) &&
        typeof event.status === "string" &&
        STATUSES.includes(event.status) &&
        (event.local_conversation_id === undefined || isOptionalId(event.local_conversation_id))
        ? {
            type: "agent_status",
            agent_id: event.agent_id,
            owner_oid: event.owner_oid,
            status: event.status as AgentStatus,
            local_conversation_id: event.local_conversation_id ?? null,
            ...(event.client_features === null || isClaim(event.client_features) ? { client_features: event.client_features } : {})
          }
        : undefined;
    case "agent_skills":
    case "agent_question":
      return isId(event.agent_id) && isId(event.owner_oid) ? { type: event.type, agent_id: event.agent_id, owner_oid: event.owner_oid } : undefined;
    case "delivery":
      return isId(event.message_id) && isId(event.agent_id) && typeof event.state === "string" && DELIVERED_STATES.includes(event.state)
        ? { type: "delivery", message_id: event.message_id, agent_id: event.agent_id, state: event.state as DeliveredState }
        : undefined;
    case "transcript":
      return isId(event.agent_id) && isId(event.owner_oid) && isId(event.last_id)
        ? { type: "transcript", agent_id: event.agent_id, owner_oid: event.owner_oid, last_id: event.last_id }
        : undefined;
    case "credential":
      return isId(event.owner_oid) && isId(event.kind) ? { type: "credential", owner_oid: event.owner_oid, kind: event.kind } : undefined;
    case "virtual_agent":
      return isId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: "virtual_agent", virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_conversation":
      return isId(event.conversation_id) && isOptionalId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: "assistant_conversation", conversation_id: event.conversation_id, virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_stop":
      return isId(event.conversation_id) && isId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: "assistant_stop", conversation_id: event.conversation_id, virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_uploads":
      return isId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: "assistant_uploads", virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_lookup":
    case "assistant_lookup_answered":
      return isId(event.lookup_id) && isId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: event.type, lookup_id: event.lookup_id, virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_deck_build":
    case "assistant_welsh":
    case "assistant_welsh_answered":
      return isId(event.job_id) && isId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: event.type, job_id: event.job_id, virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_pod_job_requested":
      return isId(event.job_id) && isId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: event.type, job_id: event.job_id, virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_pod_job":
      return isId(event.job_id) && isId(event.conversation_id) && isId(event.owner_oid)
        ? { type: event.type, job_id: event.job_id, conversation_id: event.conversation_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_docmosis_index":
      return isId(event.request_id) && isId(event.virtual_agent_id) && isId(event.owner_oid)
        ? { type: "assistant_docmosis_index", request_id: event.request_id, virtual_agent_id: event.virtual_agent_id, owner_oid: event.owner_oid }
        : undefined;
    case "assistant_docmosis_library":
      return isId(event.owner_oid) ? { type: "assistant_docmosis_library", owner_oid: event.owner_oid } : undefined;
    case "bulk_scan_spec":
      return isId(event.owner_oid) ? { type: "bulk_scan_spec", owner_oid: event.owner_oid } : undefined;
    case "feedback":
      return isId(event.project_id) && isOptionalId(event.link_id) ? { type: "feedback", project_id: event.project_id, link_id: event.link_id } : undefined;
    case "feedback_mention":
      return Array.isArray(event.person_oids) && event.person_oids.length > 0 && event.person_oids.every(isId)
        ? { type: "feedback_mention", person_oids: [...event.person_oids] }
        : undefined;
    case "visual_regression":
      return isId(event.verification_id) && Array.isArray(event.removed_oids) && event.removed_oids.every(isId)
        ? { type: "visual_regression", verification_id: event.verification_id, removed_oids: [...event.removed_oids] }
        : undefined;
    default:
      return undefined;
  }
}

import { type AgentRef, canReadMessage, canViewTranscript, feedbackProjectAccess, isOwner, visualRegressionAccess } from "../access/rules.ts";
import type { LoadedThreadMessage } from "../messages/direct-thread.ts";
import type { Match, PostScope } from "../messages/feed.ts";
import type { ApiMessage } from "../messages/shape.ts";
import { loadMessage } from "../messages/store.ts";
import type { Database } from "../store/prisma.ts";
import type { HubEvent } from "./events.ts";
import type { EventHub } from "./hub.ts";
import type { Listener } from "./listener.ts";
import { sharedLoads } from "./shared-load.ts";
import { type OnOpen, type Send, sseEvent } from "./sse.ts";

/**
 * What `/api/ui/stream` sends one browser tab: the events on the hub that the viewer may see and the page asked for.
 *
 * - `post`: a post on the watched topics, matched `any` or `all`, or any post when the page watches `everything`.
 *   Posts are readable by everyone signed in.
 * - `agent_status`: a status change of the watched agent, or of the current session of any of the viewer's listed
 *   chats on their own computer, when the viewer owns it. `conversation_id` names that chat, or is null for any other
 *   agent. The Assistant's chat shows from it whether its session is working, and the sidebar and its search recolour
 *   a local chat's laptop mark from it. One frame serves both, so a local chat that is also the open one is sent one
 *   frame, and the chat is named from the NOTIFY itself rather than read per event. `client_features` is there
 *   whenever the claim was written, which is how the chat keeps the restart note in step without re-reading.
 * - `direct` and `delivery`: a message in the watched agent's thread, or a change to its delivery, when the viewer
 *   can still see that agent and read that message.
 * - `transcript`: the watched agent's transcript has new entries, up to `last_id`, when the viewer may still read
 *   it. Only the id is sent; the page reads the entries through `/api/ui/agents/{id}/transcript`.
 * - `agent_skills`: the watched agent reported a changed list of skills, when the viewer may see them; or, on a page
 *   watching no agent, any of the viewer's own agents did, which is how the Assistant's new-chat screen keeps the
 *   pod's list (`podSkills`) current. A page watching an agent hears only that agent's, so a conversation is not
 *   re-read for a sibling session. Only the id is sent; the page re-reads, which hands its composer the new list.
 * - `agent_question`: the watched agent asked a question, or one of its questions was answered, when the viewer can
 *   still see that agent. Only the id is sent; the page re-reads, which hands the thread the cards.
 * - `virtual_agent`: one of the viewer's own virtual agents changed, so the Assistant re-reads its page, its sign-in
 *   codes included, and any settings section that is open re-reads its data. Only the id is sent; what is re-read is
 *   read under its own rule.
 * - `assistant_conversation`: one of the viewer's own assistant conversations changed. Only the id is sent, and only
 *   to its owner; the page re-reads it.
 * - `assistant_pod_job`: one of the viewer's own pod jobs finished. Only the ids are sent, and only to the person it
 *   ran for; the panel waiting on it reads it back.
 * - `feedback`: something of a prototype feedback project changed, when the viewer is its owner or on its team. Only
 *   the ids are sent; the project's pages re-read it under their own rule. The review shell polls instead, since a
 *   reviewer is on no team. The team is read once per event per pod (`sharedFeedbackTeamLoader`), as a post is.
 * - `visual_regression`: a visual regression verification changed, when the viewer is its owner or on its team, or
 *   the change took them off it, so their sidebar drops it. Only the id is sent; the pages re-read it under their own
 *   rule. The team is read as a feedback project's is (`sharedVisualRegressionTeamLoader`).
 * - `resync`: the pod's listener reconnected and NOTIFYs may have been missed, or the viewer saved or deleted a
 *   credential, perhaps from the CLI; either way the page should re-read. Also sent once `LISTEN` becomes active
 *   when the stream opened before it was, since anything committed until then was never notified.
 *
 * A post is read once per pod and shared by every stream, since anyone may read it, and a feedback project's team is
 * read once per pod per event and judged per viewer, since a team does change while a connection is open. Every other
 * rule below is answered from the event's own `owner_oid` or from the agent the stream opened on, and what either says
 * cannot change while a connection is open — an agent does not change hands. Work is chained so
 * frames leave in the order the hub published them.
 */

export interface UiWatch {
  /** Normalised slugs, or `everything` for every post; empty watches no posts. */
  topics: PostScope;
  match: Match;
  /** The agent whose thread the page shows, already checked visible when the stream opened. */
  agent: AgentRef | null;
}

export interface UiStreamSources {
  hub: EventHub;
  listener: Pick<Listener, "ready" | "connected">;
  viewerOid: string;
  post: (id: bigint) => Promise<ApiMessage | undefined>;
  direct: (id: bigint) => Promise<LoadedThreadMessage | undefined>;
  /** A feedback project's owner and team, or `undefined` for none; without it, no `feedback` frame is sent. */
  feedbackTeam?: (projectId: string) => Promise<FeedbackTeam | undefined>;
  /** A verification's owner and team, or `undefined` for none; without it, no `visual_regression` frame is sent. */
  visualRegressionTeam?: (verificationId: string) => Promise<FeedbackTeam | undefined>;
}

export interface FeedbackTeam {
  ownerOid: string;
  memberOids: string[];
}

const RESYNC = sseEvent({ event: "resync", data: "{}" });

/** Posts are never edited, so the TTL only bounds how long the pod holds one. */
const SHARED_POST_TTL_MS = 10_000;

const globalForUiPosts = globalThis as unknown as { agentHubUiPosts?: (id: bigint) => Promise<ApiMessage | undefined> };

/** The pod's one post loader for every UI stream, so a post event costs one read however many tabs are open. */
export function sharedPostLoader(db: Database): (id: bigint) => Promise<ApiMessage | undefined> {
  globalForUiPosts.agentHubUiPosts ??= sharedLoads((id: bigint) => loadMessage(db, id), { ttlMs: SHARED_POST_TTL_MS });
  return globalForUiPosts.agentHubUiPosts;
}

export function matchesTopics(messageTopics: readonly string[], watch: Pick<UiWatch, "topics" | "match">): boolean {
  const topics = watch.topics;
  if (topics === "everything") {
    return true;
  }
  if (topics.length === 0) {
    return false;
  }
  return watch.match === "all" ? topics.every((topic) => messageTopics.includes(topic)) : topics.some((topic) => messageTopics.includes(topic));
}

/** The frame an event becomes for this viewer, or `undefined` when it is not theirs to see. */
export async function selectFrame(event: HubEvent, watch: UiWatch, sources: Omit<UiStreamSources, "hub" | "listener">): Promise<string | undefined> {
  switch (event.type) {
    case "post": {
      if (watch.topics !== "everything" && watch.topics.length === 0) {
        return undefined;
      }
      const message = await sources.post(BigInt(event.message_id));
      if (message === undefined || message.kind !== "post" || !matchesTopics(message.topics, watch)) {
        return undefined;
      }
      return sseEvent({ id: message.id, event: "post", data: JSON.stringify({ message }) });
    }
    case "agent_status": {
      const agent = watch.agent;
      const watched = agent?.id === event.agent_id && isOwner(sources.viewerOid, agent);
      const localChat = event.local_conversation_id !== null && isOwner(sources.viewerOid, { ownerOid: event.owner_oid });
      if (!watched && !localChat) {
        return undefined;
      }
      return sseEvent({
        event: "agent_status",
        data: JSON.stringify({
          agent_id: event.agent_id,
          status: event.status,
          conversation_id: event.local_conversation_id,
          ...(event.client_features === undefined ? {} : { client_features: event.client_features })
        })
      });
    }
    case "direct": {
      const agent = watch.agent;
      if (agent === null || (event.target_agent_id !== agent.id && event.author_agent_id !== agent.id)) {
        return undefined;
      }
      if (!isOwner(sources.viewerOid, agent)) {
        return undefined;
      }
      const loaded = await sources.direct(BigInt(event.message_id));
      if (loaded === undefined || !canReadMessage(sources.viewerOid, loaded.ref)) {
        return undefined;
      }
      return sseEvent({ id: loaded.message.id, event: "direct", data: JSON.stringify({ message: loaded.message }) });
    }
    case "delivery": {
      const agent = watch.agent;
      if (agent === null || event.agent_id !== agent.id || !isOwner(sources.viewerOid, agent)) {
        return undefined;
      }
      return sseEvent({ event: "delivery", data: JSON.stringify({ message_id: event.message_id, state: event.state }) });
    }
    case "transcript": {
      const agent = watch.agent;
      if (agent === null || event.agent_id !== agent.id || !canViewTranscript(sources.viewerOid, agent)) {
        return undefined;
      }
      return sseEvent({ event: "transcript", data: JSON.stringify({ agent_id: event.agent_id, last_id: event.last_id }) });
    }
    case "agent_skills": {
      const agent = watch.agent;
      const shown =
        agent === null ? isOwner(sources.viewerOid, { ownerOid: event.owner_oid }) : event.agent_id === agent.id && isOwner(sources.viewerOid, agent);
      if (!shown) {
        return undefined;
      }
      return sseEvent({ event: "agent_skills", data: JSON.stringify({ agent_id: event.agent_id }) });
    }
    case "agent_question": {
      const agent = watch.agent;
      if (agent === null || event.agent_id !== agent.id || !isOwner(sources.viewerOid, agent)) {
        return undefined;
      }
      return sseEvent({ event: "agent_question", data: JSON.stringify({ agent_id: event.agent_id }) });
    }
    // Never sent to a browser: it is how one agent's stream recognises a post of its own. The post itself arrives as
    // the `post` event beside it, which is what puts it in front of everyone watching its topics, tags and all.
    case "tagged_post":
      return undefined;
    case "credential":
      return isOwner(sources.viewerOid, { ownerOid: event.owner_oid }) ? RESYNC : undefined;
    case "virtual_agent":
      return isOwner(sources.viewerOid, { ownerOid: event.owner_oid })
        ? sseEvent({ event: "virtual_agent", data: JSON.stringify({ virtual_agent_id: event.virtual_agent_id }) })
        : undefined;
    case "assistant_conversation":
      return isOwner(sources.viewerOid, { ownerOid: event.owner_oid })
        ? sseEvent({ event: "assistant_conversation", data: JSON.stringify({ conversation_id: event.conversation_id }) })
        : undefined;
    // Never sent to a browser: it is an instruction to the conversation's pod. The stop is recorded on the
    // conversation in the same transaction, and the `assistant_conversation` beside it is what redraws the thread.
    case "assistant_stop":
      return undefined;
    // Also an instruction to the pod. The settings dialog is rendered by the page, and both the request and the
    // pod's report revalidate `/assistant`, so there is nothing for an open stream to tell a browser about.
    case "assistant_uploads":
      return undefined;
    // A lookup is asked and answered between the hub and the pod; the browser that asked is waiting on its own
    // request for the answer, so no stream needs to carry either.
    case "assistant_lookup":
    case "assistant_lookup_answered":
      return undefined;
    // The same for a Welsh job: the Welsh page reads its own job back.
    case "assistant_welsh":
    case "assistant_welsh_answered":
      return undefined;
    // An instruction to the pod; the slides panel reads its own build back.
    case "assistant_deck_build":
      return undefined;
    // An instruction to the pod; its answer is the `assistant_pod_job` below.
    case "assistant_pod_job_requested":
      return undefined;
    case "assistant_pod_job":
      return isOwner(sources.viewerOid, { ownerOid: event.owner_oid })
        ? sseEvent({ event: "assistant_pod_job", data: JSON.stringify({ job_id: event.job_id, conversation_id: event.conversation_id }) })
        : undefined;
    // An instruction to the pod as well.
    case "assistant_docmosis_index":
      return undefined;
    // The owner's template library has a new answer; only their own tabs hear of it, and read the status again.
    case "assistant_docmosis_library":
      return isOwner(sources.viewerOid, { ownerOid: event.owner_oid }) ? sseEvent({ event: "assistant_docmosis_library", data: "{}" }) : undefined;
    // The owner's forms are rows of their sidebar: only their own tabs hear of a change, and read the list again.
    case "bulk_scan_spec":
      return isOwner(sources.viewerOid, { ownerOid: event.owner_oid }) ? sseEvent({ event: "bulk_scan_spec", data: "{}" }) : undefined;
    case "feedback": {
      const team = await sources.feedbackTeam?.(event.project_id);
      if (team === undefined || feedbackProjectAccess(sources.viewerOid, team, team.memberOids) === "none") {
        return undefined;
      }
      return sseEvent({ event: "feedback", data: JSON.stringify({ project_id: event.project_id, link_id: event.link_id }) });
    }
    // Only the people a comment names hear of it, and only that they were named: the list says by whom, and where.
    case "feedback_mention":
      return event.person_oids.includes(sources.viewerOid) ? sseEvent({ event: "feedback_mention", data: "{}" }) : undefined;
    case "visual_regression": {
      if (!event.removed_oids.includes(sources.viewerOid)) {
        const team = await sources.visualRegressionTeam?.(event.verification_id);
        if (team === undefined || visualRegressionAccess(sources.viewerOid, team, team.memberOids) === "none") {
          return undefined;
        }
      }
      return sseEvent({ event: "visual_regression", data: JSON.stringify({ verification_id: event.verification_id }) });
    }
    case "resync":
      return RESYNC;
  }
}

export function uiStream(watch: UiWatch, { hub, listener, ...sources }: UiStreamSources): OnOpen {
  return (send: Send) => {
    let chain: Promise<void> = Promise.resolve();
    let open = true;

    if (!listener.connected()) {
      chain = listener.ready().then(() => {
        if (open) {
          send(RESYNC);
        }
      });
    }

    const unsubscribe = hub.subscribe((event) => {
      chain = chain
        .then(async () => {
          const frame = await selectFrame(event, watch, sources);
          if (open && frame !== undefined) {
            send(frame);
          }
        })
        .catch((error: unknown) => {
          console.warn(`a UI stream could not read a ${event.type} event: ${error instanceof Error ? error.message : String(error)}`);
        });
    });

    return () => {
      open = false;
      unsubscribe();
    };
  };
}

/** Short, because a member taken off a team should stop hearing of it; the frame carries only ids either way. */
const SHARED_TEAM_TTL_MS = 2_000;

const globalForFeedbackTeams = globalThis as unknown as { agentHubFeedbackTeams?: (projectId: string) => Promise<FeedbackTeam | undefined> };

/** The pod's one feedback-team loader for every UI stream, so a feedback event costs one read however many tabs are open. */
export function sharedFeedbackTeamLoader(
  load: (projectId: string) => Promise<FeedbackTeam | undefined>
): (projectId: string) => Promise<FeedbackTeam | undefined> {
  globalForFeedbackTeams.agentHubFeedbackTeams ??= sharedLoads(load, { ttlMs: SHARED_TEAM_TTL_MS });
  return globalForFeedbackTeams.agentHubFeedbackTeams;
}

const globalForVisualRegressionTeams = globalThis as unknown as {
  agentHubVisualRegressionTeams?: (verificationId: string) => Promise<FeedbackTeam | undefined>;
};

/** The pod's one verification-team loader for every UI stream, as `sharedFeedbackTeamLoader` is for feedback. */
export function sharedVisualRegressionTeamLoader(
  load: (verificationId: string) => Promise<FeedbackTeam | undefined>
): (verificationId: string) => Promise<FeedbackTeam | undefined> {
  globalForVisualRegressionTeams.agentHubVisualRegressionTeams ??= sharedLoads(load, { ttlMs: SHARED_TEAM_TTL_MS });
  return globalForVisualRegressionTeams.agentHubVisualRegressionTeams;
}

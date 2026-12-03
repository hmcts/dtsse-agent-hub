"use client";

import { isChat } from "@/assistant/sidebar";
import type { ConversationMark, SidebarKind } from "@/assistant/views";
import { useLiveLocalSession } from "@/components/assistant/LiveLocalSessions";
import { LocalMark } from "@/components/assistant/LocalMark";
import { PodMark } from "@/components/assistant/PodMark";
import { SessionMark } from "@/components/assistant/SessionMark";
import { FeedbackIcon, FormIcon, VerificationIcon } from "@/components/sidebar/icons";

/** What `ChatMark` reads of a sidebar row or a search result. */
export type MarkedItem =
  | { kind: Exclude<SidebarKind, "feedback" | "form" | "verification">; id: string; mark: ConversationMark }
  | { kind: "feedback"; id: string; marked: boolean }
  | { kind: "form"; id: string; marked: boolean }
  | { kind: "verification"; id: string; marked: boolean };

/**
 * The mark beside an item's title, wherever the person's sidebar items are listed: the grouped list and the results
 * of its search.
 *
 * One component for both, because the two lists showing the same item differently is the fault this is here to
 * prevent. Whether to mark is decided on the server (`showsMarks`); all that is left here is which component says it.
 * A local chat's session follows its live status where one holds (`LiveLocalSessions`).
 */
export function ChatMark({ item }: Readonly<{ item: MarkedItem }>) {
  const live = useLiveLocalSession(item.id);
  if (!isChat(item)) {
    if (!item.marked) {
      return null;
    }
    if (item.kind === "feedback") {
      return <SessionMark words="Feedback project" colour="text-asst-muted" working={false} icon={<FeedbackIcon />} />;
    }
    return item.kind === "form" ? (
      <SessionMark words="Bulk Scan form" colour="text-asst-muted" working={false} icon={<FormIcon />} />
    ) : (
      <SessionMark words="Visual regression verification" colour="text-asst-muted" working={false} icon={<VerificationIcon />} />
    );
  }
  if (item.mark === null) {
    return null;
  }
  return item.mark.where === "computer" ? <LocalMark session={live ?? item.mark.session} /> : <PodMark session={item.mark.session} />;
}

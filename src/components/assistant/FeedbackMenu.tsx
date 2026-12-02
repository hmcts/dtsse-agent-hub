"use client";

import { useState } from "react";
import { ROW_MENU_ITEM, RowMenuArchive, RowMenuCopied, RowMenuFrame, useRowMenu } from "@/components/assistant/RowMenu";
import { type ShareProjectActions, ShareProjectDialog } from "@/components/assistant/ShareProjectDialog";
import { reviewPath } from "@/components/feedback/dev/look";
import { ARCHIVED_PROJECT_DAYS } from "@/feedback/limits";

const NOT_COPIED = "the link could not be copied; open the project to copy it from there";

/**
 * A feedback project's options in the sidebar, in the shape of `ChatMenu`: pin it for the viewer alone, copy a share
 * link, share it with collaborators, or archive it. Share and Archive are offered only to its owner (`archivable`), and
 * Copy only while it has a live link.
 */
export function FeedbackMenu({
  title,
  pinned,
  links,
  archivable,
  projectId,
  loadTeam,
  setMembers,
  onPin,
  onArchive,
  onOpen,
  triggerClassName
}: {
  title: string;
  pinned: boolean;
  links: { label: string; token: string }[];
  archivable: boolean;
  projectId: string;
  onPin: (pinned: boolean) => Promise<void>;
  onArchive: () => Promise<void>;
  onOpen?: () => void;
  triggerClassName: string;
} & ShareProjectActions) {
  const menu = useRowMenu<"menu" | "links" | "archive" | "copied">("menu", onOpen);
  const [sharing, setSharing] = useState(false);
  const label = `Options for ${title}`;
  const { open, show, close, run } = menu;

  async function copy(token: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${reviewPath(token)}`);
      show("copied");
    } catch {
      menu.fail(NOT_COPIED);
    }
  }

  const item = ROW_MENU_ITEM;
  const [only] = links;
  return (
    <RowMenuFrame
      menu={menu}
      label={label}
      triggerClassName={triggerClassName}
      after={
        sharing ? (
          <ShareProjectDialog projectId={projectId} title={title} loadTeam={loadTeam} setMembers={setMembers} onClose={() => setSharing(false)} />
        ) : null
      }
    >
      {open === "menu" ? (
        <div role="menu" aria-label={label} className="flex flex-col gap-0.5">
          <button type="button" role="menuitem" className={item} onClick={() => void run(pinned ? "unpin" : "pin", () => onPin(!pinned))}>
            {pinned ? "Unpin" : "Pin"}
          </button>
          {only === undefined ? null : (
            <button
              type="button"
              role="menuitem"
              aria-haspopup={links.length > 1 ? "menu" : undefined}
              className={item}
              onClick={() => (links.length > 1 ? show("links") : void copy(only.token))}
            >
              Copy share link
            </button>
          )}
          {archivable ? (
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                close();
                setSharing(true);
              }}
            >
              Share project…
            </button>
          ) : null}
          {archivable ? (
            <button type="button" role="menuitem" className={`${item} text-asst-error`} onClick={() => show("archive")}>
              Archive project
            </button>
          ) : null}
        </div>
      ) : null}
      {open === "links" ? (
        <div role="menu" aria-label="Copy share link" className="flex flex-col gap-0.5">
          {links.map((link) => (
            <button key={link.token} type="button" role="menuitem" className={`${item} truncate`} onClick={() => void copy(link.token)}>
              {link.label}
            </button>
          ))}
        </div>
      ) : null}
      {open === "copied" ? <RowMenuCopied>Share link copied.</RowMenuCopied> : null}
      {open === "archive" ? (
        <RowMenuArchive
          menu={menu}
          question={`Archive this project? Its share links stop working at once, and it is deleted after ${ARCHIVED_PROJECT_DAYS} days.`}
          onArchive={onArchive}
        />
      ) : null}
    </RowMenuFrame>
  );
}

"use client";

import { ROW_MENU_ITEM, RowMenuArchive, RowMenuCopied, RowMenuFrame, type RowMenuState, useRowMenu } from "@/components/assistant/RowMenu";
import { verificationPath } from "@/components/visual-regression/look";
import { ARCHIVED_VERIFICATION_DAYS } from "@/visual-regression/limits";

const NOT_COPIED = "the link could not be copied; open the verification to copy it from the address bar";

type View = "menu" | "archive" | "copied";

/**
 * A visual regression verification's options in the sidebar, in the shape of `FeedbackMenu`: pin it for the viewer
 * alone, copy its address for someone on its team, or archive it, which is offered only to its owner (`archivable`).
 */
export function VerificationMenu({
  title,
  pinned,
  archivable,
  verificationId,
  onPin,
  onArchive,
  onOpen,
  triggerClassName
}: Readonly<{
  title: string;
  pinned: boolean;
  archivable: boolean;
  verificationId: string;
  onPin: (pinned: boolean) => Promise<void>;
  onArchive: () => Promise<void>;
  onOpen?: () => void;
  triggerClassName: string;
}>) {
  const menu = useRowMenu<View>("menu", onOpen);
  const label = `Options for ${title}`;

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${verificationPath(verificationId)}`);
      menu.show("copied");
    } catch {
      menu.fail(NOT_COPIED);
    }
  }

  return (
    <RowMenuFrame menu={menu} label={label} triggerClassName={triggerClassName}>
      {menu.open === "menu" ? <VerificationMenuItems menu={menu} label={label} pinned={pinned} archivable={archivable} onPin={onPin} onCopy={copy} /> : null}
      {menu.open === "copied" ? <RowMenuCopied>Link copied. Only the verification's team can open it.</RowMenuCopied> : null}
      {menu.open === "archive" ? (
        <RowMenuArchive
          menu={menu}
          question={`Archive this verification? It leaves every list now, and is deleted after ${ARCHIVED_VERIFICATION_DAYS} days.`}
          onArchive={onArchive}
        />
      ) : null}
    </RowMenuFrame>
  );
}

function VerificationMenuItems({
  menu,
  label,
  pinned,
  archivable,
  onPin,
  onCopy
}: Readonly<{
  menu: RowMenuState<View>;
  label: string;
  pinned: boolean;
  archivable: boolean;
  onPin: (pinned: boolean) => Promise<void>;
  onCopy: () => Promise<void>;
}>) {
  return (
    <div role="menu" aria-label={label} className="flex flex-col gap-0.5">
      <button type="button" role="menuitem" className={ROW_MENU_ITEM} onClick={() => void menu.run(pinned ? "unpin" : "pin", () => onPin(!pinned))}>
        {pinned ? "Unpin" : "Pin"}
      </button>
      <button type="button" role="menuitem" className={ROW_MENU_ITEM} onClick={() => void onCopy()}>
        Copy link
      </button>
      {archivable ? (
        <button type="button" role="menuitem" className={`${ROW_MENU_ITEM} text-asst-error`} onClick={() => menu.show("archive")}>
          Archive verification
        </button>
      ) : null}
    </div>
  );
}

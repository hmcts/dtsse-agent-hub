"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AssistantModal } from "@/components/assistant/AssistantModal";
import { rowHref } from "@/components/assistant/rowHref";
import { SECONDARY } from "@/components/feedback/dev/look";
import { call } from "@/components/feedback/dev/parts";
import { TeamEditor } from "@/components/feedback/dev/TeamEditor";
import type { FeedbackPerson } from "@/feedback/store";
import type { ActionResult } from "@/web/action";

export interface ShareProjectActions {
  loadTeam: (input: { projectId: unknown }) => Promise<ActionResult<{ owner: FeedbackPerson; members: FeedbackPerson[] }>>;
  setMembers: (input: { projectId: string; memberOids: unknown }) => Promise<ActionResult<{ members: FeedbackPerson[] }>>;
}

/**
 * Shares a feedback project with collaborators: who is on its team, a picker to change it, and the project's link to
 * send them. The team is read when the dialog opens, so the sidebar's data stays small.
 *
 * It is portalled into the `.asst-theme` root, not `body`: it has to leave the transformed sidebar, but every
 * `--asst-*` colour is declared on the theme root, so a sibling of it has no backgrounds or borders.
 */
export function ShareProjectDialog({
  projectId,
  title,
  onClose,
  loadTeam,
  setMembers
}: Readonly<{ projectId: string; title: string; onClose: () => void } & ShareProjectActions>) {
  const [team, setTeam] = useState<{ owner: FeedbackPerson; members: FeedbackPerson[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean | null>(null);

  useEffect(() => {
    let current = true;
    void call(() => loadTeam({ projectId })).then((result) => {
      if (current) {
        if (result.ok) {
          setTeam({ owner: result.owner, members: result.members });
        } else {
          setProblem(result.error);
        }
      }
    });
    return () => {
      current = false;
    };
  }, [loadTeam, projectId]);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${rowHref({ kind: "feedback", id: projectId })}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  if (typeof document === "undefined") return null;

  return createPortal(
    <AssistantModal title={`Share ${title}`} onClose={onClose} className="max-w-md">
      <p className="text-[13px] text-asst-muted">Team members can see every comment and recording, manage links and scenarios, and edit the project.</p>
      {team === null ? (
        <p role={problem === null ? "status" : "alert"} className={`text-[13px] ${problem === null ? "" : "text-asst-error"}`}>
          {problem ?? "Loading the team"}
        </p>
      ) : (
        <>
          <p className="text-[13px]">Owner: {team.owner.name}</p>
          <TeamEditor
            projectId={projectId}
            ownerOid={team.owner.oid}
            members={team.members}
            setMembers={setMembers}
            onSaved={(members) => setTeam({ ...team, members })}
          />
        </>
      )}
      <div>
        <button type="button" className={SECONDARY} onClick={() => void copy()}>
          Copy project link
        </button>
      </div>
      <output className="block text-[13px]">{copiedText(copied)}</output>
    </AssistantModal>,
    document.querySelector<HTMLElement>(".asst-theme") ?? document.body
  );
}

function copiedText(copied: boolean | null): string {
  if (copied === null) return "";
  return copied ? "Project link copied." : "The link could not be copied; copy it from the address bar of the project's page.";
}

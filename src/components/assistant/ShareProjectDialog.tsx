"use client";

import { useEffect, useRef, useState } from "react";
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
  const close = useRef<HTMLButtonElement>(null);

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
    close.current?.focus();
    return () => {
      current = false;
    };
  }, [loadTeam, projectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/assistant/feedback/${projectId}`);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Share ${title}`}
        className="flex w-full max-w-md flex-col gap-3 rounded-xl border border-asst-strong bg-asst-hover p-4 shadow-2xl"
      >
        <h2 className="text-[15px] font-semibold">{`Share ${title}`}</h2>
        <p className="text-[13px] text-asst-muted">Team members can see every comment and recording, manage links and scenarios, and edit the project.</p>
        {team === null ? (
          <p role={problem === null ? "status" : "alert"} className={`text-[13px] ${problem === null ? "" : "text-asst-error"}`}>
            {problem ?? "Loading the team"}
          </p>
        ) : (
          <>
            <ul className="flex flex-col gap-1 text-[13px]" aria-label="Team">
              <li>
                {team.owner.name} <span className="text-asst-faint">owner</span>
              </li>
              {team.members.map((member) => (
                <li key={member.oid}>{member.name}</li>
              ))}
            </ul>
            <TeamEditor projectId={projectId} ownerOid={team.owner.oid} members={team.members} setMembers={setMembers} />
          </>
        )}
        <div className="flex items-center justify-between gap-2">
          <button type="button" className={SECONDARY} onClick={() => void copy()}>
            Copy project link
          </button>
          <button ref={close} type="button" className={SECONDARY} onClick={onClose}>
            Close
          </button>
        </div>
        <p role="status" className="text-[13px]">
          {copied === null ? "" : copied ? "Project link copied." : "The link could not be copied; copy it from the address bar of the project's page."}
        </p>
      </div>
    </div>
  );
}

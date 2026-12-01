"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FeedbackPerson } from "@/feedback/store";
import type { ActionResult } from "@/web/action";
import { PRIMARY } from "./look";
import { call, PeoplePicker, type PickedPerson } from "./parts";

/** Picks a project's team and saves it. The project's page and the sidebar's share dialog both use it. */
export function TeamEditor({
  projectId,
  ownerOid,
  members,
  setMembers,
  onSaved
}: Readonly<{
  projectId: string;
  ownerOid: string;
  members: readonly FeedbackPerson[];
  setMembers: (input: { projectId: string; memberOids: unknown }) => Promise<ActionResult<{ members: FeedbackPerson[] }>>;
  /** Told the saved team, for a parent that keeps the members this compares against. */
  onSaved?: (members: FeedbackPerson[]) => void;
}>) {
  const router = useRouter();
  const [people, setPeople] = useState<PickedPerson[]>([...members]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const changed = people.length !== members.length || people.some((person) => !members.some((member) => member.oid === person.oid));

  async function save(): Promise<void> {
    setBusy(true);
    setMessage(null);
    const result = await call(() => setMembers({ projectId, memberOids: people.map((person) => person.oid) }));
    setBusy(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    setPeople(result.members);
    onSaved?.(result.members);
    setMessage({ ok: true, text: "The team is saved." });
    router.refresh();
  }

  return (
    <div className="flex max-w-md flex-col gap-2">
      <PeoplePicker label="Change the team" people={people} onChange={setPeople} exclude={[ownerOid]} disabled={busy} />
      <div>
        <button type="button" className={PRIMARY} disabled={busy || !changed} onClick={() => void save()}>
          Save team
        </button>
      </div>
      {message?.ok === false ? (
        <p role="alert" className="text-[13px] text-asst-error">
          {message.text}
        </p>
      ) : (
        <output className="block text-[13px] text-asst-ok">{message?.text ?? ""}</output>
      )}
    </div>
  );
}

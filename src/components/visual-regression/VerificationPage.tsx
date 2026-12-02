"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { DANGER, FIELD, PRIMARY, plural, SECONDARY, when } from "@/components/feedback/dev/look";
import { call } from "@/components/feedback/dev/parts";
import { TeamEditor } from "@/components/feedback/dev/TeamEditor";
import { ARCHIVED_VERIFICATION_DAYS, MAX_RETENTION_DAYS, MAX_VERIFICATION_NAME, MIN_RETENTION_DAYS } from "@/visual-regression/limits";
import type { VerificationPerson, VerificationView } from "@/visual-regression/store";
import { COMPARISONS, comparisonOf, scopeText } from "@/visual-regression/verification";
import type { ActionResult } from "@/web/action";
import { type CheckDraft, CheckFields, checkInput, checkProblem } from "./CheckFields";
import { TAB_LABELS, TABS, type VerificationTab, VISUAL_REGRESSION_PATH, verificationPath } from "./look";

/** The server actions a verification's page hands its tabs. */
export interface VerificationActions {
  setMembers: (input: { verificationId: unknown; memberOids: unknown }) => Promise<ActionResult<{ members: VerificationPerson[] }>>;
  updateSettings: (input: { verificationId: unknown; settings: unknown }) => Promise<ActionResult<{ verification: VerificationView }>>;
  archive: (input: { verificationId: unknown }) => Promise<ActionResult>;
}

/** One verification, for its owner and team: what it checks, its runs, its team, and, for its owner, its settings. */
export function VerificationPage({
  verification,
  tab,
  actions
}: Readonly<{ verification: VerificationView; tab: VerificationTab; actions: VerificationActions }>) {
  const owner = verification.access === "owner";
  const archived = verification.archivedAt !== null;
  const tabs = TABS.filter((t) => t !== "settings" || owner);

  return (
    <div className="flex flex-col gap-5">
      {archived ? (
        <p role="note" className="rounded-lg border-l-4 border-asst-warn bg-asst-field px-4 py-2.5 text-[13px]">
          This verification is archived, and will be deleted soon.
        </p>
      ) : null}
      <nav aria-label="Verification sections">
        <ul className="flex flex-wrap gap-1 border-b border-asst-line">
          {tabs.map((t) => (
            <li key={t}>
              <Link
                href={`${verificationPath(verification.id)}?tab=${t}`}
                aria-current={t === tab ? "page" : undefined}
                className={`-mb-px inline-flex border-b-2 px-3 py-2 text-[13px] ${t === tab ? "border-asst-accent font-semibold text-asst-text" : "border-transparent text-asst-muted hover:text-asst-text"}`}
              >
                {TAB_LABELS[t]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {tab === "overview" ? <Overview verification={verification} /> : null}
      {tab === "runs" ? <Runs /> : null}
      {tab === "people" ? <People verification={verification} actions={actions} owner={owner && !archived} /> : null}
      {tab === "settings" && owner ? <Settings verification={verification} actions={actions} /> : null}
    </div>
  );
}

function Overview({ verification }: Readonly<{ verification: VerificationView }>) {
  return (
    <section aria-labelledby="verification-checks" className="flex flex-col gap-3">
      <h2 id="verification-checks" className="text-[15px] font-semibold">
        What it checks
      </h2>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[13px]">
        <dt className="text-asst-muted">Compares</dt>
        <dd>{comparisonOf(verification.comparison)?.label}</dd>
        <dt className="text-asst-muted">New service at</dt>
        <dd className="break-all">
          {verification.targetUrl}
          {verification.defaultTarget ? <span className="text-asst-faint"> (the default)</span> : null}
        </dd>
        <dt className="text-asst-muted">Checks</dt>
        <dd>{scopeText(verification.scope, verification.scopeValue)}</dd>
        <dt className="text-asst-muted">Runs kept for</dt>
        <dd>{plural(verification.retentionDays, "day")}</dd>
        <dt className="text-asst-muted">Owner</dt>
        <dd>{verification.owner.name}</dd>
        <dt className="text-asst-muted">Started</dt>
        <dd>
          <time dateTime={verification.createdAt}>{when(verification.createdAt)}</time>
        </dd>
      </dl>
    </section>
  );
}

function Runs() {
  return (
    <section aria-labelledby="verification-runs" className="flex flex-col gap-3">
      <h2 id="verification-runs" className="text-[15px] font-semibold">
        Runs
      </h2>
      <div className="flex flex-col items-start gap-2 rounded-xl border border-dashed border-asst-line px-5 py-6">
        <p className="text-[15px]">No runs yet.</p>
        <p className="text-[13px] text-asst-muted">
          Running a check from here is coming soon. Each run will compare the new service against the baseline and list what differs, with a report to open.
        </p>
      </div>
    </section>
  );
}

function People({ verification, actions, owner }: Readonly<{ verification: VerificationView; actions: VerificationActions; owner: boolean }>) {
  return (
    <section aria-labelledby="verification-team" className="flex flex-col gap-3">
      <h2 id="verification-team" className="text-[15px] font-semibold">
        Team
      </h2>
      <ul className="flex flex-col gap-1 text-[13px]">
        <li>
          {verification.owner.name} <span className="text-asst-faint">owner</span>
        </li>
        {verification.members.map((member) => (
          <li key={member.oid}>{member.name}</li>
        ))}
      </ul>
      {owner ? (
        <TeamEditor
          projectId={verification.id}
          ownerOid={verification.owner.oid}
          members={verification.members}
          setMembers={({ projectId, memberOids }) => actions.setMembers({ verificationId: projectId, memberOids })}
        />
      ) : null}
    </section>
  );
}

function Settings({ verification, actions }: Readonly<{ verification: VerificationView; actions: VerificationActions }>) {
  const router = useRouter();
  const ids = useId();
  const archived = verification.archivedAt !== null;
  const comparison = comparisonOf(verification.comparison) ?? COMPARISONS[0];
  const [name, setName] = useState(verification.name);
  const [check, setCheck] = useState<CheckDraft>({
    targetUrl: verification.defaultTarget ? "" : verification.targetUrl,
    scope: verification.scope,
    scopeValue: verification.scopeValue ?? ""
  });
  const [retention, setRetention] = useState(String(verification.retentionDays));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function save(): Promise<void> {
    const days = Number(retention);
    const problem =
      name.trim() === ""
        ? "Give the verification a name"
        : name.trim().length > MAX_VERIFICATION_NAME
          ? `Keep the name to ${MAX_VERIFICATION_NAME} characters`
          : !Number.isInteger(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS
            ? `Keep runs for between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS} days`
            : checkProblem(check);
    if (problem !== null) {
      setMessage({ ok: false, text: problem });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await call(() =>
      actions.updateSettings({ verificationId: verification.id, settings: { name: name.trim(), ...checkInput(check), retention_days: days } })
    );
    setBusy(false);
    setMessage(result.ok ? { ok: true, text: "Settings saved." } : { ok: false, text: result.error });
    if (result.ok) {
      router.refresh();
    }
  }

  async function archive(): Promise<void> {
    setBusy(true);
    const result = await call(() => actions.archive({ verificationId: verification.id }));
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    router.push(VISUAL_REGRESSION_PATH);
  }

  return (
    <div className="flex flex-col gap-8">
      <form
        method="post"
        noValidate
        className="flex max-w-md flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 className="text-[15px] font-semibold">Verification</h2>
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-name`}>Name</label>
          <input id={`${ids}-name`} value={name} disabled={archived} onChange={(event) => setName(event.target.value)} className={FIELD} />
        </div>
        <CheckFields comparison={comparison} draft={check} onChange={setCheck} disabled={archived} />
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-retention`}>Keep runs for (days)</label>
          <input
            id={`${ids}-retention`}
            type="number"
            min={MIN_RETENTION_DAYS}
            max={MAX_RETENTION_DAYS}
            value={retention}
            disabled={archived}
            onChange={(event) => setRetention(event.target.value)}
            className={`${FIELD} w-28`}
          />
        </div>
        <div>
          <button type="submit" className={PRIMARY} disabled={busy || archived}>
            Save settings
          </button>
        </div>
        <p role={message?.ok === false ? "alert" : "status"} className={`text-[13px] ${message?.ok === false ? "text-asst-error" : "text-asst-ok"}`}>
          {message?.text ?? ""}
        </p>
      </form>

      {archived ? null : (
        <section aria-labelledby={`${ids}-archive`} className="flex flex-col gap-2">
          <h2 id={`${ids}-archive`} className="text-[15px] font-semibold">
            Archive
          </h2>
          <p className="text-[13px] text-asst-body">
            Archiving takes the verification out of every list. It and its runs are deleted {plural(ARCHIVED_VERIFICATION_DAYS, "day")} later.
          </p>
          <div>
            <button type="button" className={DANGER} onClick={() => setConfirming(true)}>
              Archive verification
            </button>
          </div>
        </section>
      )}
      {confirming ? <ArchiveDialog name={verification.name} busy={busy} onCancel={() => setConfirming(false)} onConfirm={() => void archive()} /> : null}
    </div>
  );
}

function ArchiveDialog({ name, busy, onCancel, onConfirm }: Readonly<{ name: string; busy: boolean; onCancel: () => void; onConfirm: () => void }>) {
  const ids = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-5">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-body`}
        className="flex w-full max-w-[440px] flex-col gap-4 rounded-2xl border border-asst-line bg-asst-hover p-[22px] shadow-2xl"
      >
        <h2 id={`${ids}-title`} className="text-lg font-semibold">
          Archive {name}?
        </h2>
        <p id={`${ids}-body`} className="text-[13px] text-asst-body">
          It leaves your list and your team's now. In {plural(ARCHIVED_VERIFICATION_DAYS, "day")} it and its runs are deleted for good.
        </p>
        <div className="flex justify-end gap-2">
          <button ref={cancel} type="button" className={SECONDARY} disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={DANGER} disabled={busy} onClick={onConfirm}>
            Archive
          </button>
        </div>
      </div>
    </div>
  );
}

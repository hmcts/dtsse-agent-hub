"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { DANGER, FIELD, PRIMARY, plural, when } from "@/components/feedback/dev/look";
import { ArchiveDialog, call, RetentionField, SaveMessage } from "@/components/feedback/dev/parts";
import { TeamEditor } from "@/components/feedback/dev/TeamEditor";
import { ARCHIVED_VERIFICATION_DAYS, MAX_RETENTION_DAYS, MIN_RETENTION_DAYS } from "@/visual-regression/limits";
import type { RunSummary } from "@/visual-regression/run-store";
import type { SecretView, SetupDraftView, SetupView } from "@/visual-regression/setup-store";
import type { VerificationPerson, VerificationView } from "@/visual-regression/store";
import type { VaultChoice } from "@/visual-regression/vault-secrets";
import { scopeText } from "@/visual-regression/verification";
import type { ActionResult } from "@/web/action";
import { type CheckDraft, CheckFields, checkInput, checkProblem, nameProblem, retentionProblem } from "./CheckFields";
import { TAB_LABELS, TABS, type VerificationTab, VISUAL_REGRESSION_PATH, verificationPath } from "./look";
import { type RunActions, RunsTab } from "./Runs";
import { type SetupActions, SetupTab } from "./SetupTab";

/** What the open tab reads beyond the verification: its runs, or its set-up and the names of its secrets. */
export interface TabData {
  runs?: RunSummary[];
  setup?: { setup: SetupView | null; draft: SetupDraftView | null; secrets: SecretView[]; vault: VaultChoice };
  /** Whether a set-up has been saved, which the Runs tab needs before it can start one. */
  hasSetup?: boolean;
}

/** The server actions a verification's page hands its tabs. */
export interface VerificationActions extends SetupActions, RunActions {
  setMembers: (input: { verificationId: unknown; memberOids: unknown }) => Promise<ActionResult<{ members: VerificationPerson[] }>>;
  updateSettings: (input: { verificationId: unknown; settings: unknown }) => Promise<ActionResult<{ verification: VerificationView }>>;
  archive: (input: { verificationId: unknown }) => Promise<ActionResult>;
}

/** One verification, for its owner and team: what it checks, its runs, its team, and, for its owner, its settings. */
export function VerificationPage({
  verification,
  tab,
  data = {},
  actions
}: Readonly<{ verification: VerificationView; tab: VerificationTab; data?: TabData; actions: VerificationActions }>) {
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
      {tab === "setup" && data.setup !== undefined ? (
        <SetupTab
          verificationId={verification.id}
          setup={data.setup.setup}
          draft={data.setup.draft}
          secrets={data.setup.secrets}
          vault={data.setup.vault}
          owner={owner && !archived}
          actions={actions}
        />
      ) : null}
      {tab === "runs" && data.runs !== undefined ? (
        <RunsTab
          verificationId={verification.id}
          scope={verification.scope}
          scopeValue={verification.scopeValue}
          runs={data.runs}
          hasSetup={data.hasSetup ?? false}
          archived={archived}
          actions={actions}
        />
      ) : null}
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
        <dt className="text-asst-muted">Reference service</dt>
        <dd className="break-all">{verification.referenceUrl}</dd>
        <dt className="text-asst-muted">New service</dt>
        <dd className="break-all">{verification.targetUrl}</dd>
        <dt className="text-asst-muted">Checks</dt>
        <dd>{scopeText(verification.scope, verification.scopeValue)}</dd>
        <dt className="text-asst-muted">Sign-in services</dt>
        <dd className="break-all">{verification.signInOrigins.length === 0 ? "None" : verification.signInOrigins.join(", ")}</dd>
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
  const [name, setName] = useState(verification.name);
  const [check, setCheck] = useState<CheckDraft>({
    referenceUrl: verification.referenceUrl,
    targetUrl: verification.targetUrl,
    scope: verification.scope,
    scopeValue: verification.scopeValue ?? "",
    signInOrigins: verification.signInOrigins.join("\n")
  });
  const [retention, setRetention] = useState(String(verification.retentionDays));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function save(): Promise<void> {
    const problem = nameProblem(name) ?? checkProblem(check) ?? retentionProblem(retention);
    if (problem !== null) {
      setMessage({ ok: false, text: problem });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await call(() =>
      actions.updateSettings({ verificationId: verification.id, settings: { name: name.trim(), ...checkInput(check), retention_days: Number(retention) } })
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
        <CheckFields draft={check} onChange={setCheck} disabled={archived} />
        <RetentionField
          id={`${ids}-retention`}
          label="Keep runs for (days)"
          value={retention}
          min={MIN_RETENTION_DAYS}
          max={MAX_RETENTION_DAYS}
          disabled={archived}
          onChange={setRetention}
        />
        <div>
          <button type="submit" className={PRIMARY} disabled={busy || archived}>
            Save settings
          </button>
        </div>
        <SaveMessage message={message} />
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
      {confirming ? (
        <ArchiveDialog
          name={verification.name}
          body={`It leaves your list and your team's now. In ${plural(ARCHIVED_VERIFICATION_DAYS, "day")} it and its runs are deleted for good.`}
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void archive()}
        />
      ) : null}
    </div>
  );
}

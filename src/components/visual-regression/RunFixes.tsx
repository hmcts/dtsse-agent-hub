"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Badge, LINK, PRIMARY, when } from "@/components/feedback/dev/look";
import { call } from "@/components/feedback/dev/parts";
import { FIX_STATE_LABELS, type FixFinding, type FixState, isSettled } from "@/visual-regression/fix";
import type { FixTargetView, FixView, RunFixes } from "@/visual-regression/fix-store";
import type { ActionResult } from "@/web/action";

export interface FixActions {
  requestFix: (input: { verificationId: unknown; runId: unknown; fix: unknown }) => Promise<ActionResult<{ fix: FixView }>>;
}

/** How often the page reads GitHub again while a fix is going; a fix takes minutes, and each read asks GitHub twice. */
const REFRESH_MS = 30_000;
const MAX_PAGES_SHOWN = 3;

const FIX_BADGES: Readonly<Record<FixState, "passed" | "differs" | "failed" | "open" | "neutral">> = {
  requested: "open",
  running: "open",
  pr: "passed",
  open: "neutral",
  "no-fix": "neutral",
  failed: "failed"
};

/**
 * A check's draft pull requests: for each list type, page and the findings several share, its findings with a tick
 * each, and the button that starts cath-service's ui-baseline-fix workflow for the ticked ones; then how that went.
 */
export function RunFixesSection({
  verificationId,
  runId,
  fixes,
  actions
}: Readonly<{ verificationId: string; runId: string; fixes: RunFixes; actions: FixActions }>) {
  const router = useRouter();
  const going = fixes.targets.some((target) => target.fix !== null && !isSettled(target.fix.state));
  useEffect(() => {
    if (!going) {
      return;
    }
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [going, router]);

  return (
    <section aria-labelledby="run-fixes" className="flex flex-col gap-3">
      <h2 id="run-fixes" className="text-[15px] font-semibold">
        Draft pull requests
      </h2>
      <p className="max-w-[760px] text-[13px]">
        Claude can open a draft pull request in cath-service that fixes what this check found, one for each list type or page. It gives every finding a verdict:
        fixed, a difference CaTH means to have, or one left for a person. Differences on more than one list type or page are fixed once, under the shared ones.
      </p>
      {fixes.setUp ? null : (
        <p role="note" className="rounded-lg border-l-4 border-asst-line bg-asst-field px-4 py-2.5 text-[13px]">
          Fixes are not set up on this deployment: it has no GitHub App for cath-service.
        </p>
      )}
      {fixes.problem === null ? null : (
        <p role="note" className="rounded-lg border-l-4 border-asst-error bg-asst-field px-4 py-2.5 text-[13px]">
          {fixes.problem}
        </p>
      )}
      <div className="flex flex-col gap-2">
        {fixes.targets.map((target) => (
          <TargetFix key={target.id} verificationId={verificationId} runId={runId} target={target} actions={actions} />
        ))}
      </div>
    </section>
  );
}

function TargetFix({
  verificationId,
  runId,
  target,
  actions
}: Readonly<{ verificationId: string; runId: string; target: FixTargetView; actions: FixActions }>) {
  const count = target.findings.length;
  return (
    <details className="rounded-lg border border-asst-line px-4 py-2.5" open={target.fix !== null && !isSettled(target.fix.state)}>
      <summary className="cursor-pointer text-[13px]">
        <span className="font-semibold">{target.kind === "shared" ? "Shared by several list types or pages" : target.label}</span>{" "}
        <span className="text-asst-muted">
          {count} {count === 1 ? "difference" : "differences"}
        </span>{" "}
        {target.fix === null ? null : <Badge status={FIX_BADGES[target.fix.state]}>{FIX_STATE_LABELS[target.fix.state]}</Badge>}
      </summary>
      <div className="flex flex-col gap-3 pt-3">
        {target.fix === null ? null : <FixStatus fix={target.fix} target={target} />}
        {target.openPull === null ? null : (
          <p className="text-[13px]">
            <a href={target.openPull.url} target="_blank" rel="noopener" className={LINK}>
              #{target.openPull.number}
            </a>{" "}
            already fixes {target.label}. Merge or close it before asking for another.
          </p>
        )}
        {target.canAsk ? (
          <FixForm verificationId={verificationId} runId={runId} target={target} actions={actions} />
        ) : (
          <FindingTable findings={target.findings} />
        )}
      </div>
    </details>
  );
}

function FixStatus({ fix, target }: Readonly<{ fix: FixView; target: FixTargetView }>) {
  const asked = fix.findingIds.length === 0 ? "every difference" : `${fix.findingIds.length} of the ${target.findings.length} differences`;
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      <p>
        {fix.requestedBy.name} asked for a fix of {asked} <time dateTime={fix.requestedAt}>{when(fix.requestedAt)}</time>.
      </p>
      <p>
        {fixOutcome(fix)}
        {fix.pr === null ? null : (
          <>
            {" "}
            <a href={fix.pr.url} target="_blank" rel="noopener" className={LINK}>
              Open #{fix.pr.number}
            </a>
          </>
        )}
        {fix.workflowUrl === null ? null : (
          <>
            {" "}
            <a href={fix.workflowUrl} target="_blank" rel="noopener" className={LINK}>
              See the workflow run
            </a>
          </>
        )}
      </p>
    </div>
  );
}

function fixOutcome(fix: FixView): string {
  switch (fix.state) {
    case "requested":
    case "running":
      return "Claude is working on it. This page checks again every 30 seconds.";
    case "pr":
      return "It opened a draft pull request. Compare the changed pages with pip before it is merged.";
    case "open":
      return "Nothing was opened: another fix pull request already covers it.";
    case "no-fix":
      return "Nothing was opened: every difference was one CaTH means to have, or one left for a person. The workflow run says which.";
    case "failed":
      return "The fix did not finish. The workflow run says why; you can ask again.";
  }
}

function FixForm({ verificationId, runId, target, actions }: Readonly<{ verificationId: string; runId: string; target: FixTargetView; actions: FixActions }>) {
  const router = useRouter();
  const id = useId();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(target.findings.map((f) => f.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = ticked.size === target.findings.length;

  const toggle = (findingId: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) {
      next.add(findingId);
    } else {
      next.delete(findingId);
    }
    setTicked(next);
  };

  return (
    <form
      method="post"
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        const findingIds = all ? [] : target.findings.filter((f) => ticked.has(f.id)).map((f) => f.id);
        void call(() => actions.requestFix({ verificationId, runId, fix: { target: target.id, finding_ids: findingIds } })).then((result) => {
          setBusy(false);
          setError(result.ok ? null : result.error);
          if (result.ok) {
            router.refresh();
          }
        });
      }}
    >
      <FindingTable
        findings={target.findings}
        ticks={{
          ticked,
          all,
          onAll: (on) => setTicked(new Set(on ? target.findings.map((f) => f.id) : [])),
          onOne: toggle,
          name: `${id}-finding`
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={PRIMARY} disabled={busy || ticked.size === 0}>
          Create draft pull request
        </button>
        <span className="text-[12px] text-asst-muted">
          {ticked.size === 0 ? "Tick at least one difference." : `${ticked.size} of ${target.findings.length} ticked`}
        </span>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-[12px] text-asst-error">
          {error}
        </p>
      )}
    </form>
  );
}

interface Ticks {
  ticked: ReadonlySet<string>;
  all: boolean;
  onAll: (on: boolean) => void;
  onOne: (findingId: string, on: boolean) => void;
  name: string;
}

function FindingTable({ findings, ticks }: Readonly<{ findings: readonly FixFinding[]; ticks?: Ticks }>) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-[12px]">
        <thead>
          <tr className="border-b border-asst-line">
            {ticks === undefined ? null : (
              <th scope="col" className="w-[1%] py-1.5 pr-3">
                <label className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <input type="checkbox" checked={ticks.all} onChange={(event) => ticks.onAll(event.target.checked)} />
                  Select all
                </label>
              </th>
            )}
            <th scope="col" className="py-1.5 pr-3">
              Difference
            </th>
            <th scope="col" className="py-1.5">
              Pages
            </th>
          </tr>
        </thead>
        <tbody>
          {findings.map((finding) => {
            const text = `${finding.category} ${finding.change}: ${finding.detail}`;
            return (
              <tr key={finding.id} className="border-b border-asst-line align-top">
                {ticks === undefined ? null : (
                  <td className="py-1.5 pr-3">
                    <input
                      type="checkbox"
                      name={ticks.name}
                      value={finding.id}
                      checked={ticks.ticked.has(finding.id)}
                      onChange={(event) => ticks.onOne(finding.id, event.target.checked)}
                      aria-label={`Fix ${text}`}
                    />
                  </td>
                )}
                <td className="break-words py-1.5 pr-3">
                  {text}
                  {finding.wcag === undefined ? null : <span className="text-asst-muted"> (WCAG {finding.wcag})</span>}
                </td>
                <td className="py-1.5 text-asst-muted">{pagesText(finding.pages)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function pagesText(pages: readonly string[]): string {
  const shown = pages.slice(0, MAX_PAGES_SHOWN).join(", ");
  return pages.length > MAX_PAGES_SHOWN ? `${shown} and ${pages.length - MAX_PAGES_SHOWN} more` : shown;
}

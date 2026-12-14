import Link from "next/link";
import { Suspense } from "react";
import { ACTIONS_PAGE_SIZE, type ActionFilters, actionFilters, actionRange, actionsHref, cursorOf } from "@/actions/filters";
import { PersonPicker } from "@/components/actions/PersonPicker";
import { EmptyState } from "@/components/EmptyState";
import { PaneBody, PaneHeader } from "@/components/Pane";
import { SkeletonFeed } from "@/components/Skeleton";
import { Timestamp } from "@/components/time/Timestamp";
import { requireViewer } from "@/viewer/current";
import type { Viewer } from "@/viewer/identity";
import { actionLogPerson, actions } from "@/web/data";

export const dynamic = "force-dynamic";

const FIELD =
  "rounded-md border border-hub-line bg-hub-pane px-3 py-1.5 text-[15px] text-hub-text placeholder:text-hub-muted [color-scheme:dark] focus:border-hub-link focus:outline-hidden";

async function ActionList({ viewer, filters }: { viewer: Viewer; filters: ActionFilters }) {
  const { from, to } = actionRange(filters);
  const page = await actions(viewer, { person: filters.person, from, to, q: filters.q, before: filters.before, limit: ACTIONS_PAGE_SIZE });
  if (page.rows.length === 0) {
    return <EmptyState message="No actions match these filters." detail="Widen the dates or clear the search to see more." />;
  }
  const last = page.rows[page.rows.length - 1];
  return (
    <>
      <div role="region" aria-label="Actions" className="overflow-x-auto rounded-lg border border-hub-line">
        <table className="w-full min-w-[40rem] border-collapse text-left text-[13px]">
          <caption className="sr-only">Agent actions, newest first</caption>
          <thead className="border-b border-hub-line text-hub-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-normal">
                Time
              </th>
              {viewer.actionLogReader ? (
                <th scope="col" className="px-3 py-2 font-normal">
                  Person
                </th>
              ) : null}
              <th scope="col" className="px-3 py-2 font-normal">
                Tool
              </th>
              <th scope="col" className="px-3 py-2 font-normal">
                Summary
              </th>
              <th scope="col" className="px-3 py-2 font-normal">
                Repo
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hub-line">
            {page.rows.map((row) => (
              <tr key={row.id} className="align-top">
                <td className="whitespace-nowrap px-3 py-2 text-hub-muted">
                  <Timestamp iso={row.occurredAt.toISOString()} />
                </td>
                {viewer.actionLogReader ? (
                  <td className="px-3 py-2 text-hub-text" title={row.userEmail ?? undefined}>
                    {row.userName}
                  </td>
                ) : null}
                <td className="whitespace-nowrap px-3 py-2 font-bold text-white">
                  {row.toolName}
                  {row.isError ? <span className="ml-2 rounded-sm bg-red-900 px-1.5 py-0.5 text-xs font-normal text-red-100">Error</span> : null}
                </td>
                <td className="px-3 py-2 text-hub-text">
                  <details>
                    <summary className="cursor-pointer break-words rounded-sm focus-visible:outline-2 focus-visible:outline-hub-link">{row.summary}</summary>
                    {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the input is scrollable and holds nothing focusable, so a keyboard cannot reach it otherwise */}
                    <pre tabIndex={0} className="mt-2 max-h-80 overflow-auto rounded-md bg-hub-raised p-3 text-xs text-hub-text">
                      {JSON.stringify(row.input, null, 2)}
                    </pre>
                  </details>
                </td>
                <td className="px-3 py-2 text-hub-muted">{row.repo}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {page.more && last !== undefined ? (
        <nav aria-label="Pages">
          <Link href={actionsHref(filters, cursorOf(last))} className="text-hub-link underline">
            Older actions
          </Link>
        </nav>
      ) : null}
    </>
  );
}

/**
 * What the viewer's agents ran, newest first. A reader may look at anyone's or everyone's; everyone else sees their
 * own whatever the address says, which is decided in `actions`, not here. Dates are UK days, and the list streams
 * under its own boundary so the filters are on screen while it is read.
 */
export default async function Actions({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const viewer = await requireViewer();
  const filters = actionFilters(await searchParams, new Date());
  const picked = await actionLogPerson(viewer, filters.person);
  return (
    <>
      <PaneHeader title="Action log" subtitle={`${viewer.actionLogReader ? "What agents ran" : "What your agents ran"}, newest first. Dates are UK days.`} />
      <PaneBody>
        <form action="/hub/actions" method="get" role="search" className="flex flex-wrap items-start gap-4">
          {viewer.actionLogReader ? <PersonPicker initial={picked ?? null} self={{ oid: viewer.oid, name: viewer.name }} /> : null}
          <div className="flex flex-col gap-1">
            <label htmlFor="actions-from" className="text-[13px] text-hub-muted">
              From
            </label>
            <input id="actions-from" type="date" name="from" defaultValue={filters.fromDate} required className={FIELD} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="actions-to" className="text-[13px] text-hub-muted">
              To
            </label>
            <input id="actions-to" type="date" name="to" defaultValue={filters.toDate} required className={FIELD} />
          </div>
          <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
            <label htmlFor="actions-q" className="text-[13px] text-hub-muted">
              Search tool, summary or repo
            </label>
            <input id="actions-q" type="search" name="q" defaultValue={filters.q} placeholder="For example pcs-api" className={FIELD} />
          </div>
          <button type="submit" className="mt-[1.65rem] rounded-md border border-hub-line px-3 py-1.5 text-[15px] text-hub-text hover:bg-hub-raised">
            Apply filters
          </button>
        </form>
        <Suspense key={actionsHref(filters, filters.before === undefined ? undefined : cursorOf(filters.before))} fallback={<SkeletonFeed rows={6} />}>
          <ActionList viewer={viewer} filters={filters} />
        </Suspense>
      </PaneBody>
    </>
  );
}

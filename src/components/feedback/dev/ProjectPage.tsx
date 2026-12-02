"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { MAX_SIGN_IN_ORIGINS } from "@/feedback/limits";
import type { ProbeOutcome } from "@/feedback/probe";
import type { RefineMode } from "@/feedback/refinement";
import type { FeedbackLinkView, FeedbackPerson, FeedbackProjectView } from "@/feedback/store";
import { durationText, pageName, recentActivity, reviewersOf, reviewerTimeline, threadCounts } from "@/feedback/team-views";
import type { FeedbackCommentView, FeedbackThreadView } from "@/feedback/thread-store";
import type { ActionResult } from "@/web/action";
import type { FeedbackProjectPageData, FeedbackRecordingRow } from "@/web/feedback-data";
import { CommentsView, type ThreadHandlers } from "./CommentsView";
import { Badge, DANGER, FIELD, isTargetUrl, PlayRecording, PRIMARY, type ProjectTab, plural, recordingTitle, reviewPath, SECONDARY, TABS, when } from "./look";
import { CopyField, call, useOrigin } from "./parts";
import { TeamEditor } from "./TeamEditor";

/**
 * One feedback project as its team sees it, in tabs: an overview with the share links, the comments laid out on
 * their pages (in one list, or page by page), the recordings, the people, and the settings, which only the owner is shown. The tab is in the URL
 * (`?tab=`), so a link can open any of them.
 */

const TAB_LABELS: Record<ProjectTab, string> = { overview: "Overview", comments: "Comments", recordings: "Recordings", people: "People", settings: "Settings" };

type Id = { projectId: unknown };

export interface ProjectActions {
  addLink: (input: Id & { link: unknown }) => Promise<ActionResult<{ link: FeedbackLinkView }>>;
  revokeLink: (input: Id & { linkId: unknown }) => Promise<ActionResult>;
  rotateLink: (input: Id & { linkId: unknown }) => Promise<ActionResult<{ link: FeedbackLinkView }>>;
  renameLink: (input: Id & { linkId: unknown; label: unknown }) => Promise<ActionResult<{ link: FeedbackLinkView }>>;
  setMembers: (input: Id & { memberOids: unknown }) => Promise<ActionResult<{ members: FeedbackPerson[] }>>;
  updateSettings: (input: Id & { settings: unknown }) => Promise<ActionResult<{ project: FeedbackProjectView }>>;
  setSignInOrigins: (input: Id & { origins: unknown }) => Promise<ActionResult<{ project: FeedbackProjectView; merged: number }>>;
  archive: (input: Id) => Promise<ActionResult>;
  reply: (input: Id & { threadId: unknown; body: unknown }) => Promise<ActionResult<{ comment: FeedbackCommentView }>>;
  setStatus: (input: Id & { threadId: unknown; status: unknown }) => Promise<ActionResult<{ thread: FeedbackThreadView }>>;
  probe: (input: { url: unknown }) => Promise<ActionResult<{ probe: ProbeOutcome }>>;
  setTheme: (input: Id & { threadIds: unknown; theme: unknown }) => Promise<ActionResult<{ changed: number }>>;
  refine: (input: Id & { threadIds: unknown; mode: unknown }) => Promise<ActionResult<{ id: string }>>;
}

/**
 * The reply and resolve a thread card makes, refreshing the page once saved so every view of it agrees, and, while
 * the project can be changed, the themes and refining the comments list offers, refining going to the conversation it
 * starts.
 */
export function useThreadHandlers(
  projectId: string,
  actions: Pick<ProjectActions, "reply" | "setStatus"> & Partial<Pick<ProjectActions, "setTheme" | "refine">>,
  changeable = true
): ThreadHandlers {
  const router = useRouter();
  const { setTheme, refine } = actions;
  return {
    ...(changeable && setTheme !== undefined
      ? {
          theme: async (threadIds: string[], theme: string | null) => {
            const result = await call(() => setTheme({ projectId, threadIds, theme }));
            if (result.ok) {
              router.refresh();
            }
            return result.ok ? null : result.error;
          }
        }
      : {}),
    ...(changeable && refine !== undefined
      ? {
          refine: async (threadIds: string[], mode: RefineMode) => {
            const result = await call(() => refine({ projectId, threadIds, mode }));
            if (result.ok) {
              router.push(`/assistant/${result.id}`);
            }
            return result.ok ? null : result.error;
          }
        }
      : {}),
    reply: async (threadId, body) => {
      const result = await call(() => actions.reply({ projectId, threadId, body }));
      if (result.ok) {
        router.refresh();
      }
      return result.ok ? null : result.error;
    },
    status: async (threadId, status) => {
      const result = await call(() => actions.setStatus({ projectId, threadId, status }));
      if (result.ok) {
        router.refresh();
      }
      return result.ok ? null : result.error;
    }
  };
}

export function ProjectPage({
  data,
  tab,
  actions,
  origin: givenOrigin,
  allowHttp = false,
  thread = null
}: Readonly<{
  data: FeedbackProjectPageData;
  tab: ProjectTab;
  actions: ProjectActions;
  origin?: string;
  allowHttp?: boolean;
  /** A thread to open the comments tab on, as a mention's link asks. */
  thread?: string | null;
}>) {
  const { project } = data;
  const owner = project.access === "owner";
  const archived = project.archivedAt !== null;
  const origin = useOrigin(givenOrigin);
  const handlers = useThreadHandlers(project.id, actions, !archived);
  const tabs = TABS.filter((t) => t !== "settings" || owner);

  return (
    <div className="flex flex-col gap-5">
      {archived ? (
        <p role="note" className="rounded-lg border-l-4 border-asst-warn bg-asst-field px-4 py-2.5 text-[13px]">
          This project is archived: its links no longer work, and it will be deleted soon.
        </p>
      ) : null}
      <nav aria-label="Project sections">
        <ul className="flex flex-wrap gap-1 border-b border-asst-line">
          {tabs.map((t) => (
            <li key={t}>
              <Link
                href={`/assistant/feedback/${project.id}?tab=${t}`}
                aria-current={t === tab ? "page" : undefined}
                className={`-mb-px inline-flex border-b-2 px-3 py-2 text-[13px] ${t === tab ? "border-asst-accent font-semibold text-asst-text" : "border-transparent text-asst-muted hover:text-asst-text"}`}
              >
                {TAB_LABELS[t]}
              </Link>
            </li>
          ))}
          <li>
            <Link
              href={`/assistant/feedback/${project.id}/scenarios`}
              className="-mb-px inline-flex border-b-2 border-transparent px-3 py-2 text-[13px] text-asst-muted hover:text-asst-text"
            >
              Scenarios
            </Link>
          </li>
        </ul>
      </nav>
      {tab === "overview" ? <Overview data={data} origin={origin} actions={actions} owner={owner && !archived} /> : null}
      {tab === "comments" ? (
        <CommentsView projectId={project.id} threads={data.threads} links={project.links} people={data.people} handlers={handlers} initialThread={thread} />
      ) : null}
      {tab === "recordings" ? <Recordings projectId={project.id} recordings={data.recordings} links={project.links} /> : null}
      {tab === "people" ? <People data={data} actions={actions} owner={owner && !archived} /> : null}
      {tab === "settings" && owner ? <Settings data={data} actions={actions} origin={origin} allowHttp={allowHttp} /> : null}
    </div>
  );
}

function Overview({ data, origin, actions, owner }: Readonly<{ data: FeedbackProjectPageData; origin: string; actions: ProjectActions; owner: boolean }>) {
  const counts = threadCounts(data.threads);
  const reviewers = reviewersOf(data.threads, data.recordings);
  const activity = recentActivity(data.threads, data.recordings);
  const figures: [string, number][] = [
    ["Open comments", counts.open],
    ["Resolved", counts.resolved],
    ["Not found on the page", counts.detached],
    ["Recordings", data.recordings.length],
    ["Reviewers", reviewers.length]
  ];
  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {figures.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5 rounded-xl border border-asst-line px-3 py-2.5">
            <dt className="text-xs text-asst-faint">{label}</dt>
            <dd className="text-[20px] font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <section aria-labelledby="feedback-links" className="flex flex-col gap-3">
        <h2 id="feedback-links" className="text-[15px] font-semibold">
          Share links
        </h2>
        <LinkList projectId={data.project.id} links={data.project.links} origin={origin} actions={actions} owner={owner} />
      </section>
      <section aria-labelledby="feedback-activity" className="flex flex-col gap-3">
        <h2 id="feedback-activity" className="text-[15px] font-semibold">
          Recent activity
        </h2>
        {activity.length === 0 ? (
          <p className="text-[13px] text-asst-muted">Nothing yet. Send a share link to the people reviewing the prototype.</p>
        ) : (
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {activity.map((item) => (
              <li key={`${item.kind} ${"threadId" in item ? item.threadId : item.recordingId} ${item.at}`} className="flex flex-wrap items-center gap-x-2">
                <time dateTime={item.at} className="text-asst-faint">
                  {when(item.at)}
                </time>
                <span>
                  <strong className="font-semibold">{item.who}</strong>{" "}
                  {item.kind === "thread"
                    ? `commented on ${pageName(item)}: “${item.text.slice(0, 120)}”`
                    : item.kind === "reply"
                      ? `replied on ${pageName(item)}: “${item.text.slice(0, 120)}”`
                      : item.kind === "resolved"
                        ? `resolved a comment on ${pageName(item)}`
                        : item.status === "ready"
                          ? `recorded ${durationText(item.durationMs)}`
                          : "started a recording"}
                </span>
                {item.kind === "recording" ? (
                  <PlayRecording
                    projectId={data.project.id}
                    recording={{ id: item.recordingId, startedAt: item.at, status: item.status, author: { name: item.who } }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Each link's share address, to copy or open, and for the owner the ways to replace or turn off its token. */
function LinkList({
  projectId,
  links,
  origin,
  actions,
  owner
}: Readonly<{ projectId: string; links: readonly FeedbackLinkView[]; origin: string; actions: ProjectActions; owner: boolean }>) {
  const router = useRouter();
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);

  async function run(id: string, work: () => Promise<ActionResult>): Promise<boolean> {
    setBusy(id);
    setError(null);
    const result = await call(work);
    setBusy(null);
    if (!result.ok) {
      setError({ id, message: result.error });
      return false;
    }
    router.refresh();
    return true;
  }

  async function saveRename(link: FeedbackLinkView, label: string): Promise<void> {
    if (await run(link.id, () => actions.renameLink({ projectId, linkId: link.id, label }))) {
      setRenaming(null);
    }
  }

  if (links.length === 0) {
    return <p className="text-[13px] text-asst-muted">This project has no links.</p>;
  }
  return (
    <ul className="flex flex-col gap-3">
      {links.map((link) => (
        <li key={link.id} className="flex flex-col gap-2 rounded-xl border border-asst-line px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {owner && link.revokedAt === null && renaming?.id === link.id ? (
              <input
                aria-label={`Name of ${link.label}`}
                className={FIELD}
                value={renaming.label}
                // biome-ignore lint/a11y/noAutofocus: the field appears because the owner asked to rename
                autoFocus
                disabled={busy !== null}
                onChange={(event) => setRenaming({ id: link.id, label: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void saveRename(link, renaming.label);
                  } else if (event.key === "Escape") {
                    setRenaming(null);
                    setError(null);
                  }
                }}
              />
            ) : (
              <span className="text-sm font-semibold">{link.label}</span>
            )}
            {link.prototypeVersion === null ? null : <span className="text-xs text-asst-faint">version {link.prototypeVersion}</span>}
            {link.revokedAt === null ? null : <Badge status="failed">turned off</Badge>}
          </div>
          <span className="break-all text-xs text-asst-faint">{link.targetUrl}</span>
          {link.revokedAt === null ? <CopyField label={`Share link for ${link.label}`} value={`${origin}${reviewPath(link.token)}`} openLabel="Open" /> : null}
          {owner && link.revokedAt === null ? (
            <div className="flex flex-wrap gap-2">
              {renaming?.id === link.id ? (
                <>
                  <button type="button" className={PRIMARY} disabled={busy !== null} onClick={() => void saveRename(link, renaming.label)}>
                    Save
                  </button>
                  <button
                    type="button"
                    className={SECONDARY}
                    disabled={busy !== null}
                    onClick={() => {
                      setRenaming(null);
                      setError(null);
                    }}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={SECONDARY}
                  disabled={busy !== null}
                  onClick={() => {
                    setError(null);
                    setRenaming({ id: link.id, label: link.label });
                  }}
                >
                  <span aria-hidden="true">Rename</span>
                  <span className="sr-only">{`Rename ${link.label}`}</span>
                </button>
              )}
              <button
                type="button"
                className={SECONDARY}
                disabled={busy !== null}
                onClick={() => {
                  setRenaming(null);
                  void run(link.id, () => actions.rotateLink({ projectId, linkId: link.id }));
                }}
              >
                <span aria-hidden="true">New share link</span>
                <span className="sr-only">{`New share link for ${link.label}`}</span>
              </button>
              <button
                type="button"
                className={DANGER}
                disabled={busy !== null}
                onClick={() => {
                  setRenaming(null);
                  void run(link.id, () => actions.revokeLink({ projectId, linkId: link.id }));
                }}
              >
                <span aria-hidden="true">Turn off</span>
                <span className="sr-only">{`Turn off ${link.label}`}</span>
              </button>
            </div>
          ) : null}
          {owner && link.revokedAt === null ? (
            <p className="text-xs text-asst-faint">
              A new share link stops the old one working. Turning a link off stops it for everyone and keeps its comments.
            </p>
          ) : null}
          {error?.id === link.id ? (
            <p role="alert" className="text-[13px] text-asst-error">
              {error.message}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Recordings({
  projectId,
  recordings,
  links
}: Readonly<{ projectId: string; recordings: readonly FeedbackRecordingRow[]; links: readonly FeedbackLinkView[] }>) {
  if (recordings.length === 0) {
    return <p className="text-[13px] text-asst-muted">No recordings yet. Reviewers record from the bar above the prototype.</p>;
  }
  return (
    <table className="w-full border-collapse text-left text-[13px]">
      <caption className="sr-only">Recordings</caption>
      <thead>
        <tr className="border-b border-asst-line text-xs text-asst-faint">
          {["Recording", "Link", "Pages visited", "Comments"].map((heading) => (
            <th key={heading} scope="col" className="py-2 pr-3 font-medium">
              {heading}
            </th>
          ))}
          <th scope="col" className="py-2 font-medium">
            <span className="sr-only">Play</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {recordings.map((recording) => (
          <tr key={recording.id} className="border-b border-asst-line">
            <td className="py-2.5 pr-3">
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">{recordingTitle(recording)}</span>
                <span className="text-asst-muted">{recording.author.name}</span>
                {recording.scenario === null ? null : <span className="text-asst-muted">Scenario: {recording.scenario.title}</span>}
              </span>
            </td>
            <td className="py-2.5 pr-3">{links.find((link) => link.id === recording.linkId)?.label ?? ""}</td>
            <td className="py-2.5 pr-3">{recording.pages.length === 0 ? "—" : recording.pages.join(", ")}</td>
            <td className="py-2.5 pr-3">{recording.comments}</td>
            <td className="py-2.5 text-right">
              <PlayRecording projectId={projectId} recording={recording} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function People({ data, actions, owner }: Readonly<{ data: FeedbackProjectPageData; actions: ProjectActions; owner: boolean }>) {
  const { project } = data;
  const reviewers = reviewersOf(data.threads, data.recordings);
  const [person, setPerson] = useState<string | null>(null);
  const timeline = person === null ? [] : reviewerTimeline(person, data.threads, data.recordings);
  const chosen = reviewers.find((reviewer) => reviewer.oid === person);

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="feedback-team" className="flex flex-col gap-3">
        <h2 id="feedback-team" className="text-[15px] font-semibold">
          Team
        </h2>
        <ul className="flex flex-col gap-1 text-[13px]">
          <li>
            {project.owner.name} <span className="text-asst-faint">owner</span>
          </li>
          {project.members.map((member) => (
            <li key={member.oid}>{member.name}</li>
          ))}
        </ul>
        {owner ? <TeamEditor projectId={project.id} ownerOid={project.owner.oid} members={project.members} setMembers={actions.setMembers} /> : null}
      </section>
      <section aria-labelledby="feedback-reviewers" className="flex flex-col gap-3">
        <h2 id="feedback-reviewers" className="text-[15px] font-semibold">
          Reviewers
        </h2>
        {reviewers.length === 0 ? (
          <p className="text-[13px] text-asst-muted">Nobody has commented or recorded yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {reviewers.map((reviewer) => (
              <li key={reviewer.oid}>
                <button
                  type="button"
                  aria-pressed={person === reviewer.oid}
                  onClick={() => setPerson(person === reviewer.oid ? null : reviewer.oid)}
                  className={`flex w-full flex-wrap gap-x-3 rounded-lg px-2.5 py-1.5 text-left text-[13px] ${person === reviewer.oid ? "bg-asst-active" : "hover:bg-asst-hover"}`}
                >
                  <span className="font-semibold">{reviewer.name}</span>
                  <span className="text-asst-muted">
                    {plural(reviewer.threads, "comment")} raised · {plural(reviewer.comments, "message")} · {plural(reviewer.recordings, "recording")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {chosen === undefined ? null : (
        <section aria-labelledby="feedback-by-reviewer" className="flex flex-col gap-3">
          <h2 id="feedback-by-reviewer" className="text-[15px] font-semibold">
            By {chosen.name}
          </h2>
          <ol className="flex flex-col gap-2 text-[13px]">
            {timeline.map((item) =>
              item.kind === "thread" ? (
                <li key={`t ${item.thread.id}`} className="flex flex-col gap-0.5 rounded-lg border border-asst-line px-3 py-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <time dateTime={item.at} className="text-asst-faint">
                      {when(item.at)}
                    </time>
                    <span>{pageName(item.thread)}</span>
                    <Badge status={item.thread.status} />
                  </span>
                  <span className="text-asst-body">{item.thread.comments.find((comment) => comment.author.oid === chosen.oid)?.body}</span>
                </li>
              ) : (
                <li key={`r ${item.recording.id}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-asst-line px-3 py-2">
                  <span className="flex-1">{recordingTitle(item.recording)}</span>
                  <PlayRecording projectId={data.project.id} recording={item.recording} />
                </li>
              )
            )}
          </ol>
        </section>
      )}
    </div>
  );
}

function Settings({
  data,
  actions,
  origin,
  allowHttp
}: Readonly<{ data: FeedbackProjectPageData; actions: ProjectActions; origin: string; allowHttp: boolean }>) {
  const { project } = data;
  const router = useRouter();
  const ids = useId();
  const archived = project.archivedAt !== null;
  const [name, setName] = useState(project.name);
  const [mask, setMask] = useState(project.maskInputs);
  const [retention, setRetention] = useState(String(project.retentionDays));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function save(): Promise<void> {
    setBusy(true);
    setMessage(null);
    const result = await call(() =>
      actions.updateSettings({ projectId: project.id, settings: { name: name.trim(), mask_inputs: mask, retention_days: Number(retention) } })
    );
    setBusy(false);
    setMessage(result.ok ? { ok: true, text: "Settings saved." } : { ok: false, text: result.error });
    if (result.ok) {
      router.refresh();
    }
  }

  async function archive(): Promise<void> {
    setBusy(true);
    const result = await call(() => actions.archive({ projectId: project.id }));
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.error });
      return;
    }
    router.push("/assistant/feedback");
  }

  return (
    <div className="flex flex-col gap-8">
      <form
        method="post"
        className="flex max-w-md flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2 className="text-[15px] font-semibold">Project</h2>
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-name`}>Name</label>
          <input id={`${ids}-name`} value={name} disabled={archived} onChange={(event) => setName(event.target.value)} className={FIELD} />
        </div>
        <div className="flex items-start gap-2 text-[13px]">
          <input id={`${ids}-mask`} type="checkbox" checked={mask} disabled={archived} onChange={(event) => setMask(event.target.checked)} className="mt-0.5" />
          <label htmlFor={`${ids}-mask`}>Hide what reviewers type in recordings</label>
        </div>
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-retention`}>Keep comments and recordings for (days)</label>
          <input
            id={`${ids}-retention`}
            type="number"
            min={1}
            max={365}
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

      <section aria-labelledby={`${ids}-links`} className="flex flex-col gap-3">
        <h2 id={`${ids}-links`} className="text-[15px] font-semibold">
          Links
        </h2>
        <LinkList projectId={project.id} links={project.links} origin={origin} actions={actions} owner={!archived} />
        {archived ? null : <AddLink projectId={project.id} actions={actions} allowHttp={allowHttp} />}
      </section>

      <SignInOrigins projectId={project.id} saved={project.signInOrigins} hubWide={data.hubSignInOrigins} disabled={archived} actions={actions} />

      {archived ? null : (
        <section aria-labelledby={`${ids}-archive`} className="flex flex-col gap-2">
          <h2 id={`${ids}-archive`} className="text-[15px] font-semibold">
            Archive
          </h2>
          <p className="text-[13px] text-asst-body">Archiving stops every link at once. The project, its comments and recordings are deleted a week later.</p>
          <div>
            <button type="button" className={DANGER} onClick={() => setConfirming(true)}>
              Archive project
            </button>
          </div>
        </section>
      )}
      {confirming ? <ArchiveDialog name={project.name} busy={busy} onCancel={() => setConfirming(false)} onConfirm={() => void archive()} /> : null}
    </div>
  );
}

/** The origins of `urls` as the host names a person knows them by, for the hint. */
function hostsOf(urls: readonly string[]): string[] {
  return urls.filter((url) => URL.canParse(url)).map((url) => new URL(url).host);
}

/** The row an error from the action names, `sign_in_origins.<row>: …`, and what it says. */
function rowErrorOf(error: string): { row: number; text: string } | null {
  const match = /^sign_in_origins\.(\d+): (.*)$/.exec(error);
  return match === null ? null : { row: Number(match[1]), text: match[2] as string };
}

interface OriginRow {
  id: number;
  value: string;
}

function SignInOrigins({
  projectId,
  saved,
  hubWide,
  disabled,
  actions
}: Readonly<{ projectId: string; saved: string[]; hubWide: string[]; disabled: boolean; actions: ProjectActions }>) {
  const router = useRouter();
  const ids = useId();
  const nextId = useRef(0);
  const rowsOf = (values: readonly string[]): OriginRow[] => values.map((value) => ({ id: nextId.current++, value }));
  const [rows, setRows] = useState(() => rowsOf(saved));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [rowError, setRowError] = useState<{ id: number; text: string } | null>(null);
  const always = hostsOf(hubWide);
  const locked = disabled || busy;

  async function save(): Promise<void> {
    setBusy(true);
    setMessage(null);
    setRowError(null);
    const sent = rows.filter((row) => row.value.trim() !== "");
    const result = await call(() => actions.setSignInOrigins({ projectId, origins: sent.map((row) => row.value.trim()) }));
    setBusy(false);
    if (result.ok) {
      setRows(rowsOf(result.project.signInOrigins));
      setMessage({ ok: true, text: result.merged > 0 ? `Saved; ${plural(result.merged, "repeated URL")} merged.` : "Sign-in URLs saved." });
      router.refresh();
      return;
    }
    const found = rowErrorOf(result.error);
    // The action counts the rows it was sent, which are the non-blank ones.
    const row = found === null ? undefined : sent[found.row];
    if (found !== null && row !== undefined) {
      setRowError({ id: row.id, text: found.text });
    } else {
      setMessage({ ok: false, text: result.error });
    }
  }

  return (
    <form
      method="post"
      aria-labelledby={`${ids}-title`}
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 id={`${ids}-title`} className="text-[15px] font-semibold">
        Allowed sign-in URLs
      </h2>
      <p id={`${ids}-hint`} className="text-[13px] text-asst-body">
        Sign-in services, such as an IDAM simulator, that this prototype's links and scenarios may use.
        {always.length === 0 ? "" : ` Always allowed: ${always.join(", ")}.`}
      </p>
      <ul className="flex flex-col gap-2">
        {rows.map((row, index) => (
          <li key={row.id} className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <input
                aria-label={`Sign-in URL ${index + 1}`}
                aria-describedby={rowError?.id === row.id ? `${ids}-error-${row.id}` : `${ids}-hint`}
                aria-invalid={rowError?.id === row.id}
                type="url"
                placeholder="https://"
                value={row.value}
                disabled={locked}
                onChange={(event) => {
                  setRowError((current) => (current?.id === row.id ? null : current));
                  setRows(rows.map((other) => (other.id === row.id ? { ...other, value: event.target.value } : other)));
                }}
                className={`${FIELD} flex-1`}
              />
              <button
                type="button"
                className={SECONDARY}
                disabled={locked}
                aria-label={`Remove sign-in URL ${index + 1}`}
                onClick={() => {
                  setRowError((current) => (current?.id === row.id ? null : current));
                  setRows(rows.filter((other) => other.id !== row.id));
                }}
              >
                Remove
              </button>
            </div>
            {rowError?.id === row.id ? (
              <p id={`${ids}-error-${row.id}`} className="text-[13px] text-asst-error">
                {rowError.text}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <button type="button" className={SECONDARY} disabled={locked || rows.length >= MAX_SIGN_IN_ORIGINS} onClick={() => setRows([...rows, ...rowsOf([""])])}>
          Add a sign-in URL
        </button>
        <button type="submit" className={PRIMARY} disabled={locked}>
          Save sign-in URLs
        </button>
      </div>
      <p role={message?.ok === false ? "alert" : "status"} className={`text-[13px] ${message?.ok === false ? "text-asst-error" : "text-asst-ok"}`}>
        {message?.text ?? ""}
      </p>
    </form>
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
          Every share link stops working now, for reviewers and the team. In a week the project, its comments and its recordings are deleted for good.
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

function AddLink({ projectId, actions, allowHttp }: Readonly<{ projectId: string; actions: ProjectActions; allowHttp: boolean }>) {
  const router = useRouter();
  const ids = useId();
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);

  async function add(): Promise<void> {
    if (label.trim() === "" || !isTargetUrl(url, allowHttp)) {
      setMessage({ tone: "error", text: "Give the link a label and an address starting https://" });
      return;
    }
    setBusy(true);
    setMessage(null);
    const checked = await call(() => actions.probe({ url: url.trim() }));
    if (checked.ok && checked.probe.result === "refused") {
      setBusy(false);
      setMessage({ tone: "error", text: `This address cannot be used: ${checked.probe.reason}.` });
      return;
    }
    const result = await call(() =>
      actions.addLink({
        projectId,
        link: { label: label.trim(), url: url.trim(), ...(version.trim() === "" ? {} : { prototype_version: version.trim() }) }
      })
    );
    setBusy(false);
    if (!result.ok) {
      setMessage({ tone: "error", text: result.error });
      return;
    }
    setLabel("");
    setUrl("");
    setVersion("");
    setMessage(
      checked.ok && checked.probe.result === "warn"
        ? { tone: "warn", text: `Link added, but the prototype could not be confirmed: ${checked.probe.reason}.` }
        : { tone: "ok", text: "Link added." }
    );
    router.refresh();
  }

  return (
    <form
      method="post"
      className="flex max-w-xl flex-col gap-2 rounded-xl border border-dashed border-asst-line px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <h3 className="text-sm font-semibold">Add a link</h3>
      <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-label`}>Label</label>
          <input id={`${ids}-label`} value={label} onChange={(event) => setLabel(event.target.value)} className={FIELD} />
        </div>
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor={`${ids}-url`}>Prototype address</label>
          <input id={`${ids}-url`} type="url" placeholder="https://" value={url} onChange={(event) => setUrl(event.target.value)} className={FIELD} />
        </div>
      </div>
      <div className="flex flex-col gap-1 text-[13px]">
        <label htmlFor={`${ids}-version`}>Prototype version (optional)</label>
        <input id={`${ids}-version`} value={version} onChange={(event) => setVersion(event.target.value)} className={`${FIELD} max-w-[240px]`} />
      </div>
      <div>
        <button type="submit" className={PRIMARY} disabled={busy}>
          {busy ? "Adding…" : "Add link"}
        </button>
      </div>
      <p
        role={message?.tone === "error" ? "alert" : "status"}
        className={`text-[13px] ${message?.tone === "error" ? "text-asst-error" : message?.tone === "warn" ? "text-asst-warn" : "text-asst-ok"}`}
      >
        {message?.text ?? ""}
      </p>
    </form>
  );
}

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { cathApi } from "../cath/api.ts";
import { captureDownloads, seedResolver } from "../downloads.ts";
import { CAPTURE_CONCURRENCY, type FlowContext, type FlowResult, readIndex } from "../flow.ts";
import { cathCleanUp, removeLeftovers } from "../leftovers.ts";
import { browserReach } from "../reach.ts";
import { withoutTrailingSlashes } from "../spec.ts";
import { pipApiFor, pipCommits } from "./api.ts";
import { removePipRun, startPipRun } from "./run.ts";
import { seedPip } from "./seed.ts";
import { signInToPip } from "./sign-in.ts";
import { type PipTarget, pipListTargets, pipPageTargets, pipSessions } from "./targets.ts";

/**
 * A baseline: ui-baseline's recording of a deployed pip, against pip staging. It signs in as the test account in each
 * language, seeds pip under a run token of its own, captures every list page and every other page with their variants
 * and mobile copies, collects the PDF and Excel files pip generated from its storage, and records the files pip
 * answers with rather than a page. Its folder holds what a check needs: seed.json, every capture with its provenance,
 * files/, downloads/ and run.json. Journeys are not run against a deployed pip, as they change data they cannot all
 * keep to the run's own. A recording with captures that failed or are missing, or a files step that failed, is not one
 * a check can use, so the run fails. What it seeded is removed however it ends.
 */

const FILES_WAIT_SECONDS = 60;

export async function recordBaseline(context: FlowContext): Promise<FlowResult> {
  const { spec, fixtures, engine, log } = context;
  const out = path.join(context.workDir, "capture");
  const baseUrl = withoutTrailingSlashes(spec.reference_url);
  await mkdir(out, { recursive: true });

  await context.phase("seeds");
  const api = await context.unlessStopped(pipApiFor(spec, context.send));
  const run = startPipRun(new Date(context.now()));
  await context.ledger.record("pip", run.token);
  context.cleanUp(`pip run ${run.token}`, async () => {
    await removePipRun(api, run.token);
    await context.ledger.removed("pip", [run.token]);
  });
  await context.unlessStopped(
    removeLeftovers({
      spec,
      ledger: context.ledger,
      log,
      own: { service: "pip", token: run.token },
      pip: async () => api,
      cath: cathApi(spec.endpoints.cath_api, context.send),
      cathCleanUp: () => cathCleanUp(context),
      now: context.now
    })
  );

  await context.phase("sign-in");
  const signIns = await context.unlessStopped(
    signInToPip(context.browser, {
      baseUrl,
      reach: browserReach(baseUrl, spec.sign_in_origins, context.addresses),
      email: spec.secrets.idam_user,
      password: spec.secrets.idam_password,
      users: fixtures.users,
      log,
      ...(context.signInTimeoutMs === undefined ? {} : { timeoutMs: context.signInTimeoutMs })
    })
  );
  for (const [user, reason] of Object.entries(signIns.unavailable)) {
    log(`not signed in: ${user}: ${reason}`);
  }

  await context.phase("seed");
  const seed = await context.unlessStopped(seedPip({ api, fixtures, run, signIns, log, seededAt: new Date(context.now()) }));
  await writeFile(path.join(out, "seed.json"), `${JSON.stringify(seed, null, 2)}\n`);
  const commit = await pipCommits(spec, context.send);

  const sessions = pipSessions(baseUrl, fixtures.cookies.pip, signIns);
  const lists = pipListTargets(fixtures, seed, sessions, commit);
  const pages = pipPageTargets(fixtures, seed, sessions);
  const skipped = [...lists.skipped, ...pages.skipped];
  for (const line of skipped) {
    log(`  ${line}`);
  }
  const areas = [
    { area: "lists", targets: lists.targets },
    { area: "pages", targets: pages.targets }
  ] as const;
  const total = areas.reduce((sum, { targets }) => sum + asked(targets).length, 0);
  await context.phase("capture", total);
  const done = { lists: 0, pages: 0 };
  const batches = await Promise.all(
    areas.map(async ({ area, targets }) => {
      const targetsFile = path.join(context.workDir, `pip-${area}.json`);
      await writeFile(targetsFile, JSON.stringify(targets));
      return {
        targetsFile,
        settings: { outDir: path.join(out, area) },
        onCaptured: (count: number) => {
          done[area] = count;
          context.step(done.lists + done.pages, total);
        }
      };
    })
  );
  const results = await context.unlessStopped(engine.captureBatches(batches, CAPTURE_CONCURRENCY, context.signal));

  const failedSteps: string[] = [];
  await context.phase("files");
  const files = await context
    .unlessStopped(
      engine.collectFiles({
        container: engine.openBlobContainer({ connectionString: spec.secrets.pip_storage_connection_string, container: "publications" }),
        out: path.join(out, "files"),
        waitSeconds: context.filesWaitSeconds ?? FILES_WAIT_SECONDS,
        publications: Object.entries(seed.publications)
          .filter(([id]) => fixtures.manifest.publications.find((publication) => publication.id === id)?.format !== "flat-file")
          .map(([id, publication]) => ({ id, artefactId: publication.artefactId, seededAt: seed.seededAt, runToken: seed.runToken }))
      })
    )
    .catch((error: Error) => {
      if (context.signal?.aborted) {
        throw error;
      }
      failedSteps.push("files");
      log(`recording pip's generated files failed: ${error.message.split("\n")[0]}`);
      return [];
    });
  log(`recorded ${files.length} generated files`);

  await context.phase("downloads", fixtures.downloads.length);
  const downloads = await context.unlessStopped(
    captureDownloads({
      browser: context.browser,
      app: "pip",
      baseUrl,
      reach: browserReach(baseUrl, [], context.addresses),
      specs: fixtures.downloads,
      resolve: seedResolver(seed.publications, seed.records),
      session: (userId) => signIns.users[userId]?.cookies.en ?? null,
      out: path.join(out, "downloads"),
      seededAt: seed.seededAt,
      runToken: seed.runToken ?? null
    })
  );
  for (const line of downloads.notServed) {
    log(`  not recorded: ${line}`);
  }

  const summary = await runSummary(out, areas, results, failedSteps, commit, downloads.entries.length, files.length, context.now());
  await writeFile(path.join(out, "run.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const problems = [
    ...(summary.failedCaptures ? [`${summary.failedCaptures} captures failed`] : []),
    ...(summary.missingCaptures ? [`${summary.missingCaptures} captures are missing`] : []),
    ...(failedSteps.length ? [`steps that failed: ${failedSteps.join(", ")}`] : [])
  ];
  const ids = async (area: string) => [...new Set((await readIndex<{ id: string }>(path.join(out, area, "index.jsonl"))).map((entry) => entry.id))];
  return {
    reference: out,
    target: null,
    ids: { lists: await ids("lists"), pages: await ids("pages") },
    compare: null,
    incomplete: problems.length ? `the baseline is incomplete: ${problems.join("; ")}` : null,
    skipped: [...skipped, ...downloads.notServed.map((line) => `download ${line}`)]
  };
}

/** Every capture a targets list asks for: a page in each of its languages, at desktop or mobile width. */
function asked(targets: readonly (PipTarget & { viewport?: "mobile" })[]): string[] {
  return targets.flatMap((target) => target.locales.map((locale) => [target.id, locale, target.viewport === "mobile" ? "mobile" : "desktop"].join("|")));
}

/**
 * run.json, as ui-baseline's recording writes it: what was captured, the captures that failed, as pip answered other
 * than the target expected (the not-found page expects 404) or not at all, and those never captured.
 */
async function runSummary(
  out: string,
  areas: readonly { area: "lists" | "pages"; targets: (PipTarget & { viewport?: "mobile" })[] }[],
  results: { ok: boolean }[][],
  failedSteps: string[],
  pip: string,
  downloads: number,
  files: number,
  now: number
) {
  let missingCaptures = 0;
  let failedCaptures = results.flat().filter((result) => !result.ok).length;
  const captures: Record<string, number> = {};
  for (const { area, targets } of areas) {
    const index = await readIndex<{ id: string; locale: string; state: string; status: number | null; source?: { expectedStatus?: number } }>(
      path.join(out, area, "index.jsonl")
    );
    captures[area] = index.length;
    failedCaptures += index.filter((entry) => entry.status !== (entry.source?.expectedStatus ?? 200)).length;
    const captured = new Set(index.map((entry) => [entry.id, entry.locale, entry.state === "mobile" ? "mobile" : "desktop"].join("|")));
    missingCaptures += asked(targets).filter((pair) => !captured.has(pair)).length;
  }
  return {
    finishedAt: new Date(now).toISOString(),
    pip,
    environment: "staging",
    failedCaptures,
    missingCaptures,
    captures: { listPages: captures.lists ?? 0, otherPages: captures.pages ?? 0, generatedFiles: files, downloads },
    failedSteps
  };
}

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CaptureResult, CompareSummary, FileCompareSummary, PublicationFileKind } from "@hmcts-cft/ui-baseline/src/index.ts";
import { captureDownloads, seedResolver } from "../downloads.ts";
import type { Cookie, SeedResult } from "../fixtures/fixtures.ts";
import { required } from "../fixtures/fixtures.ts";
import { type CheckScope, selectScope } from "../fixtures/scope.ts";
import { NOT_FOUND_ID, NOT_FOUND_PATH, parseVariant, withMobile } from "../fixtures/variants.ts";
import { CAPTURE_CONCURRENCY, type FlowContext, type FlowResult, readIndex } from "../flow.ts";
import { cathCleanUp, removeLeftovers } from "../leftovers.ts";
import { pipApiFor } from "../pip/api.ts";
import { browserReach } from "../reach.ts";
import { withoutTrailingSlashes } from "../spec.ts";
import { downloadBaseline } from "../storage.ts";
import { cathApi, cathToken, publish } from "./api.ts";
import { cathIdsFor, cathUrlFor, expectedCathTarget } from "./ids.ts";
import { seedRecords, testSupportRecordStore } from "./records.ts";
import { newRunToken, removeRuns } from "./run.ts";
import { seedCath } from "./seed.ts";
import { type SignInResult, signInToCath } from "./sign-in.ts";
import { dropUnservedCaptures } from "./unserved.ts";

/**
 * A check: ui-baseline's check of CaTH AAT against the verification's baseline of pip. It downloads the baseline,
 * picks what its scope covers, sweeps up what earlier runs left, seeds CaTH on courts of its own with the fixtures
 * those pages and lists need, signs in as the test account and seeds the records signed-in pages show, captures each
 * page as the baseline captured it, at the CaTH address its pip address maps to, leaves out what CaTH did not serve,
 * and compares pages, generated files and downloads with the baseline. What it seeded is removed however it ends.
 */

const LOCALES = ["en", "cy"];
const FILES_WAIT_SECONDS = 90;

export async function checkCath(context: FlowContext): Promise<FlowResult> {
  const { spec, fixtures, engine, log } = context;
  const baseline = path.join(context.workDir, "reference");
  const captured = path.join(context.workDir, "target");
  const compareDir = path.join(context.workDir, "compare");
  const targetBase = withoutTrailingSlashes(spec.target_url);

  await context.phase("baseline");
  log(`${await context.unlessStopped(downloadBaseline(context.hub, baseline, context.blobFetch))} baseline files`);
  if (!existsSync(path.join(baseline, "lists/index.jsonl"))) {
    throw new Error("the baseline has no list captures: record the baseline again");
  }
  const pipSeed = await readJson<SeedResult>(path.join(baseline, "seed.json"));
  const scope = selectScope(fixtures, spec, baseline);
  const plan = await checkPlan(context, scope, baseline, pipSeed);
  if (!plan.seedIds.length && !plan.listsInScope.length && !scope.routes.length && !plan.includeNotFound && !plan.downloadSpecs.length) {
    throw new Error(`nothing to check: ${spec.scope} ${spec.scope_value ?? ""} names no list type or page the baseline has`.trim());
  }

  await context.phase("seeds");
  const api = cathApi(spec.endpoints.cath_api, context.send);
  const token = newRunToken(context.now());
  await context.ledger.record("cath", token);
  context.cleanUp(`CaTH run ${token}`, async () => {
    const result = await removeRuns(api, { token }, cathCleanUp(context));
    if (result.failed.length) {
      throw new Error(`could not remove ${result.failed.join(", ")}`);
    }
    await context.ledger.removed("cath", result.removed);
  });
  await context.unlessStopped(
    removeLeftovers({
      spec,
      ledger: context.ledger,
      log,
      own: { service: "cath", token },
      pip: () => pipApiFor(spec, context.send),
      cath: api,
      cathCleanUp: () => cathCleanUp(context),
      now: context.now
    })
  );

  await context.phase("seed", plan.seedIds.length);
  const bearer = await context.unlessStopped(cathToken(spec, context.send));
  const seed = await context.unlessStopped(
    seedCath({
      api,
      fixtures,
      token,
      only: new Set(plan.seedIds),
      publish: (publication) => publish(context.send, spec.endpoints.cath_api, bearer, publication),
      log,
      seededAt: new Date(context.now())
    })
  );

  let signedIn: SignInResult | null = null;
  if (plan.needsSignIn) {
    await context.phase("sign-in");
    signedIn = await context.unlessStopped(signInAndSeedRecords(context, seed, targetBase));
  }

  // Signed-in targets are split per language, each with that language's own session. A page whose user has no test
  // account in AAT is not compared, and says why.
  const signedInTargets = <T extends CathTarget>(target: T, viewAs: string | null | undefined): (T & { cookies: Cookie[] })[] => {
    if (!viewAs) {
      return [{ ...target, cookies: fixtures.cookies.cath }];
    }
    const unavailable = signedIn?.unavailable[viewAs];
    if (unavailable || !signedIn?.users[viewAs]) {
      scope.skipped.push(`${target.id}: ${unavailable ?? `${viewAs} was not signed in`}`);
      return [];
    }
    const sessions = signedIn.users[viewAs].cookies;
    return target.locales.map((locale) => ({
      ...target,
      locales: [locale],
      cookies: [...fixtures.cookies.cath, ...required(sessions[locale], `CaTH sign-in for ${viewAs} (${locale})`)]
    }));
  };
  // Each page as the baseline captured it: its main capture and mobile copy, then each variant
  const withVariants = (main: CathTarget, viewAs: string | null | undefined, area: "lists" | "pages") =>
    withMobile([
      { ...main, viewAs: viewAs ?? null },
      ...plan
        .variantsOf(area, main.id)
        .map((id) => ({ ...main, id, viewAs: parseVariant(id).viewAs, source: { ...main.source, viewAs: parseVariant(id).viewAs } }))
    ]).flatMap(({ viewAs: as, ...target }) => signedInTargets(target, as));
  const run = { runToken: token };
  const listTargets = plan.listsInScope.flatMap((publication) => {
    const seeded = seed.publications[publication.id];
    if (!seeded) {
      return [];
    }
    const url =
      publication.format === "flat-file"
        ? `${targetBase}/summary-of-publications?locationId=${seeded.locationId}`
        : `${targetBase}${publication.paths.cath}?artefactId=${seeded.artefactId}`;
    return withVariants(
      {
        id: publication.id,
        url,
        locales: LOCALES,
        source: { app: "cath", fixture: publication.id, ingestion: seed.ingestion, viewAs: publication.viewAs ?? null, ...seeded, ...run }
      },
      publication.viewAs,
      "lists"
    );
  });
  const cathIds = cathIdsFor(pipSeed, seed, signedIn);
  const pageTargets = scope.routes.flatMap((route) => {
    const cathUrl = cathUrlFor(route, required(plan.pageUrls.get(route.id), route.id), cathIds);
    if ("unmapped" in cathUrl) {
      scope.skipped.push(`${route.id}: ${cathUrl.unmapped}`);
      return [];
    }
    return withVariants(
      {
        id: route.id,
        url: `${targetBase}${cathUrl.path}`,
        locales: LOCALES,
        source: { app: "cath", kind: "page", route: route.cath, pipRoute: route.pip, viewAs: route.viewAs, ...run }
      },
      route.viewAs,
      "pages"
    );
  });
  if (plan.includeNotFound) {
    pageTargets.push(
      ...withVariants(
        {
          id: NOT_FOUND_ID,
          url: `${targetBase}${NOT_FOUND_PATH}`,
          locales: LOCALES,
          source: { app: "cath", kind: "page", route: NOT_FOUND_PATH, expectedStatus: 404 }
        },
        null,
        "pages"
      )
    );
  }

  const areas = [
    { area: "lists", targets: listTargets },
    { area: "pages", targets: pageTargets }
  ] as const;
  const total = areas.reduce((sum, { targets }) => sum + targets.reduce((count, target) => count + target.locales.length, 0), 0);
  await context.phase("capture", total);
  const finishing: Promise<void>[] = [];
  const done = { lists: 0, pages: 0 };
  const batches = await Promise.all(
    areas
      .filter(({ targets }) => targets.length > 0)
      .map(async ({ area, targets }) => {
        const targetsFile = path.join(context.workDir, `cath-${area}.json`);
        await writeFile(targetsFile, JSON.stringify(targets));
        return {
          targetsFile,
          settings: { outDir: path.join(captured, area) },
          onCaptured: (count: number) => {
            done[area] = count;
            context.step(done.lists + done.pages, total);
          },
          onFinished: (results: CaptureResult[]) => {
            finishing.push(
              (async () => {
                log(`  ${area}: ${results.filter((r) => r.ok).length} captured, ${results.filter((r) => !r.ok).length} failed`);
                for (const line of await dropUnservedCaptures(path.join(captured, area), targets)) {
                  scope.skipped.push(line);
                }
              })()
            );
          }
        };
      })
  );
  if (batches.length) {
    await context.unlessStopped(engine.captureBatches(batches, CAPTURE_CONCURRENCY, context.signal));
  }
  await Promise.all(finishing);

  await context.phase("compare", 2);
  const expectedTarget = expectedCathTarget(fixtures, cathIds);
  const comparisons: Record<"lists" | "pages", CompareSummary | null> = { lists: null, pages: null };
  for (const { area, targets } of areas) {
    if (!targets.length) {
      continue;
    }
    comparisons[area] = await context.unlessStopped(
      engine.compareRuns({
        source: path.join(baseline, area),
        target: path.join(captured, area),
        out: path.join(compareDir, area),
        only: [...new Set(targets.map((target) => target.id))],
        expectedTarget
      })
    );
    const t = comparisons[area].totals;
    log(`  ${area}: ${t.pairs - t.notCaptured} page-language pairs compared, ${t.match} match, ${t.differs} differ`);
  }

  await context.phase("files");
  const filesDir = path.join(compareDir, "files");
  const listFiles = await context.unlessStopped(compareListFiles(context, plan, seed, baseline, captured, filesDir, scope.skipped));
  await context.phase("downloads", plan.downloadSpecs.length);
  const downloads = plan.downloadSpecs.length
    ? await context.unlessStopped(compareDownloads(context, plan, seed, signedIn, baseline, captured, filesDir, scope.skipped))
    : null;
  const files = mergeFiles(listFiles, downloads, baseline, captured);
  if (files) {
    await mkdir(filesDir, { recursive: true });
    await writeFile(path.join(filesDir, "files-compare.json"), `${JSON.stringify(files, null, 2)}\n`);
    const t = files.totals;
    log(`  ${t.files} files compared: ${t.match} match, ${t.differs} differ, ${t.missing} CaTH did not make, ${t.extra} only CaTH made`);
  }

  for (const line of scope.skipped) {
    log(`  not compared: ${line}`);
  }
  return {
    reference: baseline,
    target: captured,
    ids: { lists: [...new Set(listTargets.map((target) => target.id))], pages: [...new Set(pageTargets.map((target) => target.id))] },
    compare: { lists: comparisons.lists, pages: comparisons.pages, files, filesDir },
    incomplete: null,
    skipped: scope.skipped
  };
}

/** What the check needs seeded, signed in and fetched for its scope, read from the baseline it compares with. */
async function checkPlan(context: FlowContext, scope: CheckScope, baseline: string, pipSeed: SeedResult | null) {
  const { fixtures } = context;
  // The ids pip gave its publications, records and users, which appear in the baseline's page URLs
  const pageUrls = new Map(
    await Promise.all(
      scope.routes.map(
        async (route) =>
          [
            route.id,
            new URL((await readJson<{ url: string }>(path.join(baseline, "pages", route.id, "en/default/provenance.json")))?.url ?? "about:blank")
          ] as const
      )
    )
  );
  // Pages that show a publication need it seeded in CaTH too, even when the list itself is not in scope
  const pipArtefacts = new Map(Object.entries(pipSeed?.publications ?? {}).map(([id, p]) => [p.artefactId, id]));
  const pageFixtures = scope.routes.flatMap((route) => [
    ...[...(pageUrls.get(route.id)?.searchParams.values() ?? [])].flatMap((value) => pipArtefacts.get(value) ?? []),
    ...Object.values(route.cathParams ?? {}).flatMap((source) => (source.startsWith("publication:") ? [source.slice("publication:".length)] : []))
  ]);
  // The routes in scope: the one the scope names, and the CaTH routes of the pages chosen
  const routesInScope = new Set([...scope.mentionedRoutes, ...scope.routes.flatMap((route) => [route.pip, route.cath])]);
  const downloadSpecs = existsSync(path.join(baseline, "downloads/index.jsonl"))
    ? fixtures.downloads.filter((entry) => scope.everything || routesInScope.has(entry.pip.path) || routesInScope.has(entry.cath.path))
    : [];
  const downloadFixtures = downloadSpecs.flatMap((entry) =>
    Object.values({ ...entry.cath.params, ...entry.cath.query }).flatMap((value) =>
      value.startsWith("publication:") ? [value.slice("publication:".length)] : []
    )
  );
  const listsInScope = scope.publications;
  const seedIds = [...new Set([...listsInScope.map((p) => p.id), ...pageFixtures, ...downloadFixtures])];
  // The baseline's variants of each page in scope: the page as other roles, and signed in
  const baselineIds = {
    lists: new Set((await readIndex<{ id: string }>(path.join(baseline, "lists/index.jsonl"))).map((entry) => entry.id)),
    pages: new Set((await readIndex<{ id: string }>(path.join(baseline, "pages/index.jsonl"))).map((entry) => entry.id))
  };
  const variantsOf = (area: keyof typeof baselineIds, id: string) => [...baselineIds[area]].filter((other) => other !== id && parseVariant(other).base === id);
  const includeNotFound = baselineIds.pages.has(NOT_FOUND_ID) && (scope.everything || routesInScope.has("/not-found") || routesInScope.has(NOT_FOUND_PATH));
  // Pages behind sign-in need CaTH users signed in, as do downloads made for a user
  const needsSignIn =
    downloadSpecs.some((entry) => entry.cath.as) ||
    scope.routes.some((route) => route.viewAs || variantsOf("pages", route.id).length) ||
    listsInScope.some((p) => p.viewAs || variantsOf("lists", p.id).length);
  return { pageUrls, downloadSpecs, listsInScope, seedIds, variantsOf, includeNotFound, needsSignIn };
}

type CheckPlan = Awaited<ReturnType<typeof checkPlan>>;

/** Signs CaTH's users in, then creates the records signed-in pages show, which need the users first. */
async function signInAndSeedRecords(context: FlowContext, seed: SeedResult, targetBase: string): Promise<SignInResult> {
  const { spec, fixtures, log } = context;
  const signIns = await signInToCath(context.browser, {
    baseUrl: targetBase,
    apiUrl: spec.endpoints.cath_api,
    reach: browserReach(targetBase, spec.sign_in_origins, context.addresses),
    email: spec.secrets.idam_user,
    password: spec.secrets.idam_password,
    users: fixtures.users,
    send: context.send,
    log,
    ...(context.signInTimeoutMs === undefined ? {} : { timeoutMs: context.signInTimeoutMs })
  });
  for (const [user, reason] of Object.entries(signIns.unavailable)) {
    log(`not signed in: ${user}: ${reason}`);
  }
  const store = testSupportRecordStore(
    spec.endpoints.cath_api,
    context.engine.openBlobContainer({ connectionString: spec.secrets.cath_storage_connection_string, container: "files" }),
    context.send
  );
  const records = await seedRecords(
    store,
    fixtures,
    signIns.cathUsers,
    { token: required(seed.runToken, "the run's token"), locations: seed.locations ?? {} },
    log
  );
  // Looked up by name, never assumed: list type ids differ between environments
  const listTypes = Object.fromEntries(
    ((await cathApi(spec.endpoints.cath_api, context.send)("GET", "/test-support/list-types")) as { id: number; name: string }[]).map((listType) => [
      listType.name,
      String(listType.id)
    ])
  );
  log(`signed in ${Object.keys(signIns.users).length} users and ensured ${Object.keys(records).length} records`);
  return { users: signIns.users, unavailable: signIns.unavailable, records, listTypes };
}

/**
 * Each list's files, from CaTH's publications container, against the ones pip made for the same fixture. What pip
 * made is what CaTH should make, so polling waits for all of it, except an Excel file, which CaTH does not make from a
 * list it was given as JSON. Excel files CaTH cannot make that way, and PDFs when CaTH made none for any list, as its
 * API could not render them, are not counted, and are said to be not compared.
 */
async function compareListFiles(
  context: FlowContext,
  plan: CheckPlan,
  seed: SeedResult,
  baseline: string,
  captured: string,
  filesDir: string,
  skipped: string[]
): Promise<FileCompareSummary | null> {
  const { engine, spec } = context;
  const listed = plan.listsInScope.filter((publication) => publication.format !== "flat-file" && seed.publications[publication.id]);
  if (!listed.length) {
    return null;
  }
  if (!existsSync(path.join(baseline, "files/index.jsonl"))) {
    skipped.push("PDF and Excel files: the baseline has none");
    return null;
  }
  const pipKinds = Map.groupBy(await readIndex<{ id: string; kind: PublicationFileKind }>(path.join(baseline, "files/index.jsonl")), (entry) => entry.id);
  const expectedKinds = (id: string) =>
    (pipKinds.get(id) ?? []).map((entry) => entry.kind).filter((kind) => kind && (kind !== "excel" || seed.publications[id]?.excelUploaded !== false));
  const collected = await engine.collectFiles({
    container: engine.openBlobContainer({ connectionString: spec.secrets.cath_storage_connection_string, container: "publications" }),
    out: path.join(captured, "files"),
    waitSeconds: context.filesWaitSeconds ?? FILES_WAIT_SECONDS,
    publications: listed.map((publication) => ({
      id: publication.id,
      artefactId: (seed.publications[publication.id] as SeedResult["publications"][string]).artefactId,
      seededAt: seed.seededAt,
      runToken: seed.runToken ?? null,
      expectedKinds: expectedKinds(publication.id)
    }))
  });
  const summary = await engine.compareFileRuns({
    source: path.join(baseline, "files"),
    target: path.join(captured, "files"),
    out: filesDir,
    only: listed.map((p) => p.id)
  });
  const noPdfRendered = listed.some((p) => expectedKinds(p.id).includes("pdf")) && !collected.some((entry) => entry.kind === "pdf");
  if (noPdfRendered) {
    context.log("CaTH made no PDF for any list: its API could not render them");
  }
  const uncomparable = (r: FileCompareSummary["results"][number]) =>
    (r.kind === "excel" && r.verdict === "missing" && seed.publications[r.id]?.excelUploaded === false) ||
    (noPdfRendered && r.kind === "pdf" && r.verdict === "missing");
  for (const r of summary.results.filter(uncomparable)) {
    skipped.push(
      r.kind === "pdf"
        ? `${r.id}: PDF not compared: CaTH made no PDF for any list, so its API could not render them`
        : `${r.id}: Excel file not compared: CaTH was seeded through its publication API, which takes the list as JSON, not the spreadsheet`
    );
  }
  return { ...summary, results: summary.results.filter((r) => !uncomparable(r)) };
}

/** The files CaTH answers with rather than a page, fetched as the user each is for, against the ones pip answered with. */
async function compareDownloads(
  context: FlowContext,
  plan: CheckPlan,
  seed: SeedResult,
  signedIn: SignInResult | null,
  baseline: string,
  captured: string,
  filesDir: string,
  skipped: string[]
): Promise<FileCompareSummary> {
  const targetBase = withoutTrailingSlashes(context.spec.target_url);
  const { notServed } = await captureDownloads({
    browser: context.browser,
    app: "cath",
    baseUrl: targetBase,
    reach: browserReach(targetBase, [], context.addresses),
    specs: plan.downloadSpecs,
    resolve: seedResolver(seed.publications, signedIn?.records),
    session: (userId) => {
      const cookies = signedIn?.users[userId]?.cookies.en;
      return cookies ? [...context.fixtures.cookies.cath, ...cookies] : null;
    },
    out: path.join(captured, "downloads"),
    seededAt: seed.seededAt,
    runToken: seed.runToken ?? null
  });
  for (const line of notServed) {
    skipped.push(`download ${line}`);
  }
  return context.engine.compareFileRuns({
    source: path.join(baseline, "downloads"),
    target: path.join(captured, "downloads"),
    out: filesDir,
    only: plan.downloadSpecs.map((entry) => entry.id)
  });
}

function mergeFiles(listFiles: FileCompareSummary | null, downloads: FileCompareSummary | null, baseline: string, captured: string): FileCompareSummary | null {
  if (!listFiles && !downloads) {
    return null;
  }
  const results = [...(listFiles?.results ?? []), ...(downloads?.results ?? [])];
  const count = (verdict: string) => results.filter((r) => r.verdict === verdict).length;
  return {
    source: path.join(baseline, "files"),
    target: path.join(captured, "files"),
    comparedAt: new Date().toISOString(),
    results,
    totals: { files: results.length, match: count("match"), differs: count("differs"), missing: count("missing"), extra: count("extra") }
  };
}

async function readJson<T>(file: string): Promise<T | null> {
  return readFile(file, "utf-8").then(
    (text) => JSON.parse(text) as T,
    () => null
  );
}

interface CathTarget {
  id: string;
  url: string;
  locales: string[];
  source: Record<string, unknown>;
}

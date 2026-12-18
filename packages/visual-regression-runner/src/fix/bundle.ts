import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { type PairResult, systemCommand } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Fixtures } from "../fixtures/fixtures.ts";
import { AREAS, type Area, type Compared, type FixTarget, fixTargets, pageLabel } from "./targets.ts";

/**
 * What a check leaves for fixing its differences, under `fix/` in the run's folder: `targets.json`, which the hub's
 * run page offers a draft pull request for each of, and one `<slug>.tar.gz` per target, which cath-service's
 * ui-baseline-fix workflow downloads. A bundle holds everything that workflow reads: the target and its findings
 * (`findings.json`), the pairs compared on the pages they are on (`results.json`), and both sides' captures of those
 * pages (`pages/<area>/<id>/<locale>/<state>/pip|cath/`), keyed by the pair's state as the findings name them.
 */

const execFileAsync = promisify(execFile);

export interface FixResult {
  area: Area;
  id: string;
  locale: string;
  state: string;
  sourceState?: string;
  targetState?: string;
  verdict: PairResult["verdict"];
}

export interface FixBundleInput {
  runId: string;
  verificationId: string;
  compared: Compared;
  fixtures: Pick<Fixtures, "manifest" | "routeMap">;
  /** Each side's captures, with `lists/` and `pages/` under it. */
  reference: string;
  target: string;
  out: string;
}

/** Writes `targets.json` and the bundles into `out`, and answers the targets; none when the check found nothing to fix. */
export async function writeFixBundles(input: FixBundleInput): Promise<FixTarget[]> {
  const targets = fixTargets(input.compared, input.fixtures);
  await rm(input.out, { recursive: true, force: true });
  if (!targets.length) {
    return targets;
  }
  await mkdir(input.out, { recursive: true });
  const staging = path.join(input.out, ".staging");
  for (const target of targets) {
    const dir = path.join(staging, target.slug);
    await stage(input, target, dir);
    // Its entries by name rather than ".", whose "./" entry cath-service's check of a bundle's members does not take
    const entries = (await readdir(dir)).sort(byCodePoint);
    await execFileAsync(systemCommand("tar"), ["-czf", path.join(input.out, `${target.slug}.tar.gz`), "-C", dir, ...entries]);
  }
  await rm(staging, { recursive: true, force: true });
  await writeFile(path.join(input.out, "targets.json"), `${JSON.stringify({ targets }, null, 2)}\n`);
  return targets;
}

async function stage(input: FixBundleInput, target: FixTarget, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const pages = new Set(target.findings.flatMap((finding) => finding.pages));
  const results: FixResult[] = [];
  for (const area of AREAS) {
    for (const result of input.compared[area]?.results ?? []) {
      if (!pages.has(pageLabel(result))) {
        continue;
      }
      results.push({
        area,
        id: result.id,
        locale: result.locale,
        state: result.state,
        ...(result.sourceState === undefined ? {} : { sourceState: result.sourceState }),
        ...(result.targetState === undefined ? {} : { targetState: result.targetState }),
        verdict: result.verdict
      });
      const to = path.join(dir, "pages", area, result.id, result.locale, result.state);
      await copyCapture(path.join(input.reference, area, result.id, result.locale, result.sourceState ?? result.state), path.join(to, "pip"));
      await copyCapture(path.join(input.target, area, result.id, result.locale, result.targetState ?? result.state), path.join(to, "cath"));
    }
  }
  await writeFile(
    path.join(dir, "findings.json"),
    `${JSON.stringify({ runId: input.runId, verificationId: input.verificationId, targets: [target] }, null, 2)}\n`
  );
  await writeFile(path.join(dir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
}

async function copyCapture(from: string, to: string): Promise<void> {
  if (existsSync(from)) {
    await cp(from, to, { recursive: true, dereference: true });
  }
}

function byCodePoint(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

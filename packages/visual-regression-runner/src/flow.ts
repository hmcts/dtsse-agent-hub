import { readFile } from "node:fs/promises";
import type { AddressGuardOptions } from "@hmcts-cft/scenario-runner/src/addresses.ts";
import type {
  BlobContainer,
  CaptureBatch,
  CaptureResult,
  CompareOptions,
  CompareSummary,
  collectFiles,
  FileCompareSummary,
  FileEntry,
  ReportInput,
  StorageSpec
} from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import type { Fixtures } from "./fixtures/fixtures.ts";
import type { HubClient } from "./hub.ts";
import type { SeedLedger } from "./seeds.ts";
import type { RunSpec } from "./spec.ts";

/**
 * What the two flows, a baseline of pip and a check of CaTH, are given by the run, and what they hand back for its
 * report. The engine is injected so the run's own logic is tested without the real browser or storage where that
 * matters.
 */

export interface Engine {
  launch: () => Promise<Browser>;
  captureBatches: (batches: CaptureBatch[], concurrency: number, signal?: AbortSignal) => Promise<CaptureResult[][]>;
  compareRuns: (options: CompareOptions) => Promise<CompareSummary>;
  compareFileRuns: (options: { source: string; target: string; out: string; only?: string[] }) => Promise<FileCompareSummary>;
  collectFiles: (options: Parameters<typeof collectFiles>[0]) => Promise<FileEntry[]>;
  openBlobContainer: (storage: StorageSpec) => BlobContainer;
  writeReport: (input: ReportInput) => Promise<{ pages: number }>;
}

export interface FlowContext {
  spec: RunSpec;
  fixtures: Fixtures;
  engine: Engine;
  hub: HubClient;
  /** The run's browser, for sign-in and downloads. */
  browser: Browser;
  /** Node fetch, held to the spec's endpoints and Entra ID. */
  send: typeof fetch;
  /** Puts and gets the run's own files at the addresses the hub signs. */
  blobFetch?: typeof fetch;
  addresses: AddressGuardOptions;
  workDir: string;
  ledger: SeedLedger;
  log: (line: string) => void;
  /** Starts a phase, telling the hub, and stops the run first if it has been asked to stop. */
  phase: (name: string, total?: number) => Promise<void>;
  step: (done: number, total: number) => void;
  /** `work`, given up as soon as the pod is told to stop. */
  unlessStopped: <T>(work: Promise<T>) => Promise<T>;
  signal?: AbortSignal;
  /** Work that runs once the run has ended however it ended, last registered first. */
  cleanUp: (label: string, work: () => Promise<void>) => void;
  now: () => number;
  /** How long a sign-in step may take, and how long generated files are waited for; the services' own by default. */
  signInTimeoutMs?: number;
  filesWaitSeconds?: number;
}

/** What a flow hands back: where each side's captures are and what the check compared, for the report. */
export interface FlowResult {
  reference: string;
  target: string | null;
  /** The ids the report covers, of list pages and of other pages. */
  ids: { lists: string[]; pages: string[] };
  compare: { lists: CompareSummary | null; pages: CompareSummary | null; files: FileCompareSummary | null; filesDir: string } | null;
  /** Why a baseline is not one a check can use, when it is not. */
  incomplete: string | null;
  /** What was left out, with why. */
  skipped: string[];
}

/** Pages captured at once in the one browser; the services are test environments, and are not to be loaded hard. */
export const CAPTURE_CONCURRENCY = 4;

/** The entries of an index.jsonl, or none when there is no index. */
export async function readIndex<T>(file: string): Promise<T[]> {
  const text = await readFile(file, "utf-8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

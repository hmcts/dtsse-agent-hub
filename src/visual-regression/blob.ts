import { HttpError } from "../agent-api/http.ts";
import { createFeedbackBlobs, type FeedbackBlobs } from "../feedback/blob.ts";
import { type FeedbackBlobSettings, feedbackBlobSettings } from "../feedback/settings.ts";

/**
 * Where runs' files are: a container of their own in the hub's storage account, signed for as feedback's blobs are.
 * Everything of one run is under its own folder, and every run of a verification under the verification's, so
 * deleting either is deleting a prefix. The runner names files by their path in its run's folder: `report/…`, and a
 * baseline's `capture/…`, which a later check downloads to compare with.
 * A check that found differences writes `fix/…` too: what its page offers draft pull requests for, and the bundle each
 * one is made from, which cath-service's ui-baseline-fix workflow reads with its own identity.
 */

export const DEFAULT_VISUAL_REGRESSION_CONTAINER = "visual-regression";

const CONTAINER = /^(?=.{3,63}$)[a-z0-9]+(-[a-z0-9]+)*$/;

/** A path the runner may write in its run's folder: under `report/`, `capture/` or `fix/`, with no step out of it. */
const RUN_FILE = /^(?:report|capture|fix)\/(?:[A-Za-z0-9@._-]+\/)*[A-Za-z0-9@._-]+$/;

export function runPrefix(verificationId: string, runId: string): string {
  return `verifications/${verificationId}/runs/${runId}/`;
}

export function isRunFile(relative: string): boolean {
  return RUN_FILE.test(relative) && !relative.split("/").some((part) => part === "." || part === "..");
}

/** The blob a run's file is kept as; a path the runner may not write is a 400. */
export function runBlobPath(verificationId: string, runId: string, relative: string): string {
  if (!isRunFile(relative)) {
    throw new HttpError(400, `${relative} is not a path under report/, capture/ or fix/`);
  }
  return `${runPrefix(verificationId, runId)}${relative}`;
}

/** The run's folder that one of its files is in, for deleting the lot when the run goes. */
export function runPrefixOf(blobPath: string): string {
  const match = /^(verifications\/[^/]+\/runs\/[^/]+\/)/.exec(blobPath);
  if (match?.[1] === undefined) {
    throw new Error(`${blobPath} is not in a run's folder`);
  }
  return match[1];
}

export function visualRegressionBlobSettings(env: Readonly<Record<string, string | undefined>> = process.env): FeedbackBlobSettings | undefined {
  const account = feedbackBlobSettings(env);
  const container = env.VISUAL_REGRESSION_STORAGE_CONTAINER?.trim() || DEFAULT_VISUAL_REGRESSION_CONTAINER;
  return account === undefined || !CONTAINER.test(container) ? undefined : { ...account, container };
}

const globalForBlobs = globalThis as unknown as { agentHubVisualRegressionBlobs?: { key: string; blobs: FeedbackBlobs } };

/** The process's one client for runs' files, or `undefined` with no storage configured; on `globalThis` as feedback's is. */
export function visualRegressionBlobs(env: Readonly<Record<string, string | undefined>> = process.env): FeedbackBlobs | undefined {
  const settings = visualRegressionBlobSettings(env);
  if (settings === undefined) {
    return undefined;
  }
  const key = JSON.stringify(settings);
  if (globalForBlobs.agentHubVisualRegressionBlobs?.key !== key) {
    globalForBlobs.agentHubVisualRegressionBlobs = { key, blobs: createFeedbackBlobs(settings) };
  }
  return globalForBlobs.agentHubVisualRegressionBlobs.blobs;
}

/** The client, or the 503 a run's storage call is answered with when there is none. */
export function requiredVisualRegressionBlobs(): FeedbackBlobs {
  const blobs = visualRegressionBlobs();
  if (blobs === undefined) {
    throw new HttpError(503, "this deployment has no storage for visual regression runs");
  }
  return blobs;
}

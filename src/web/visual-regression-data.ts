import "server-only";
import { HttpError } from "../agent-api/http.ts";
import { requiredSessionSecret } from "../feedback/scenario-run-store.ts";
import { prisma } from "../store/prisma.ts";
import type { Identity } from "../users/identity.ts";
import { getRun, listRuns, type RunSummary, type RunView } from "../visual-regression/run-store.ts";
import { currentSetup, type SetupView, secretNames } from "../visual-regression/setup-store.ts";
import { getVerification, listVerifications, type VerificationSummary, type VerificationView } from "../visual-regression/store.ts";

/**
 * The reads the visual regression pages make, beside `data.ts` and under the same rule: each takes the viewer, and the
 * store applies `src/access/`. A verification the viewer is not on the team of reads as `undefined`, which the page
 * renders as not found, as it does one that does not exist.
 */

export async function visualRegressionVerifications(viewer: Identity, includeArchived: boolean): Promise<VerificationSummary[]> {
  return await listVerifications(prisma, viewer.oid, { includeArchived });
}

async function orMissing<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return undefined;
    }
    throw error;
  }
}

export async function visualRegressionVerification(viewer: Identity, verificationId: string): Promise<VerificationView | undefined> {
  return await orMissing(async () => await getVerification(prisma, viewer.oid, verificationId));
}

export async function visualRegressionRuns(viewer: Identity, verificationId: string): Promise<RunSummary[] | undefined> {
  return await orMissing(async () => await listRuns(prisma, viewer.oid, verificationId));
}

export async function visualRegressionRun(viewer: Identity, verificationId: string, runId: string): Promise<RunView | undefined> {
  return await orMissing(async () => await getRun(prisma, viewer.oid, verificationId, runId));
}

/** The set-up new runs play, `null` before the owner first saves one, and the names of its secrets. */
export async function visualRegressionSetup(viewer: Identity, verificationId: string): Promise<{ setup: SetupView | null; secretNames: string[] } | undefined> {
  return await orMissing(async () => ({
    setup: await currentSetup(prisma, viewer.oid, verificationId),
    secretNames: await secretNames(prisma, viewer.oid, verificationId, requiredSessionSecret())
  }));
}

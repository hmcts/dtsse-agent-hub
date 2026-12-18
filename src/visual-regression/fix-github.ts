import { createPrivateKey, createSign } from "node:crypto";
import { FIX_DEFAULT_BRANCH, FIX_LABEL, FIX_REPOSITORY, FIX_WORKFLOW, type PullRef, targetsInMarker, type WorkflowRunState } from "./fix.ts";
import { type ReadVaultSecret, readVaultSecret } from "./vault-reader.ts";

/**
 * cath-service as the fixes reach it: a GitHub App installed on the repository, whose installation token may run its
 * workflows and read its pull requests, and nothing else. The App's id and private key are read from the vault
 * `VISUAL_REGRESSION_FIX_VAULT` names only when they are needed, so a hub without them starts all the same and its run
 * pages say fixes are not set up.
 */

export const FIX_APP_ID_SECRET = "ui-baseline-fix-github-app-id";
export const FIX_APP_KEY_SECRET = "ui-baseline-fix-github-app-private-key";

const API = "https://api.github.com";
const API_VERSION = "2022-11-28";
/** GitHub takes an App's JWT for up to ten minutes; a minute back covers a clock a little ahead of GitHub's. */
const JWT_LIFETIME_S = 9 * 60;
const JWT_SKEW_S = 60;
/** An installation token lasts an hour; a fresh one is asked for with five minutes still to go. */
const TOKEN_MARGIN_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;

export interface FixGitHub {
  /** Starts the workflow with these inputs, and answers the workflow run it started. */
  dispatch: (inputs: Readonly<Record<string, string>>) => Promise<{ workflowRunId: number; url: string }>;
  workflowRun: (id: number) => Promise<WorkflowRunState | null>;
  /** The pull request whose head is this branch of cath-service, open, closed or merged. */
  pullOnBranch: (branch: string) => Promise<PullRef | null>;
  /** Every open fix pull request, with the targets its body says it covers. */
  openFixPulls: () => Promise<(PullRef & { targets: string[] })[]>;
}

export class FixGitHubError extends Error {}

export interface FixGitHubOptions {
  appId: string;
  privateKey: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export function createFixGitHub({ appId, privateKey, fetch: send = fetch, now = Date.now }: FixGitHubOptions): FixGitHub {
  const key = createPrivateKey(privateKey);
  let token: { value: string; expiresAt: number } | undefined;

  const call = async (path: string, init: { method?: string; body?: unknown; bearer: string }): Promise<Response> => {
    const response = await send(`${API}${path}`, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${init.bearer}`,
        "x-github-api-version": API_VERSION,
        ...(init.body === undefined ? {} : { "content-type": "application/json" })
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    return response;
  };

  const ok = async (response: Response, what: string): Promise<unknown> => {
    if (!response.ok) {
      const message = await response
        .json()
        .then((body: unknown) => (body as { message?: unknown }).message)
        .catch(() => undefined);
      throw new FixGitHubError(`GitHub refused to ${what} (${response.status}${typeof message === "string" ? `: ${message}` : ""})`);
    }
    return response.status === 204 ? null : await response.json();
  };

  const appJwt = (): string => {
    const issued = Math.floor(now() / 1000) - JWT_SKEW_S;
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: issued, exp: issued + JWT_LIFETIME_S, iss: appId })}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(key).toString("base64url");
    return `${unsigned}.${signature}`;
  };

  const installationToken = async (): Promise<string> => {
    if (token !== undefined && token.expiresAt - TOKEN_MARGIN_MS > now()) {
      return token.value;
    }
    const jwt = appJwt();
    const installation = (await ok(await call(`/repos/${FIX_REPOSITORY}/installation`, { bearer: jwt }), `find the App on ${FIX_REPOSITORY}`)) as {
      id: number;
    };
    const issued = (await ok(
      await call(`/app/installations/${installation.id}/access_tokens`, {
        method: "POST",
        bearer: jwt,
        body: {
          repositories: [FIX_REPOSITORY.split("/")[1]],
          permissions: { actions: "write", pull_requests: "read", metadata: "read" }
        }
      }),
      "issue a token"
    )) as { token: string; expires_at: string };
    token = { value: issued.token, expiresAt: Date.parse(issued.expires_at) };
    return token.value;
  };

  const repo = async (path: string, what: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> =>
    await ok(await call(`/repos/${FIX_REPOSITORY}${path}`, { ...init, bearer: await installationToken() }), what);

  return {
    dispatch: async (inputs) => {
      const answer = (await repo(`/actions/workflows/${FIX_WORKFLOW}/dispatches`, "start the fix", {
        method: "POST",
        body: { ref: FIX_DEFAULT_BRANCH, inputs, return_run_details: true }
      })) as { workflow_run_id?: unknown; html_url?: unknown } | null;
      if (typeof answer?.workflow_run_id !== "number" || typeof answer.html_url !== "string") {
        throw new FixGitHubError("GitHub started the fix but did not say which workflow run it is");
      }
      return { workflowRunId: answer.workflow_run_id, url: answer.html_url };
    },
    workflowRun: async (id) => {
      const response = await call(`/repos/${FIX_REPOSITORY}/actions/runs/${id}`, { bearer: await installationToken() });
      if (response.status === 404) {
        return null;
      }
      const run = (await ok(response, "read the fix's workflow run")) as { status: string; conclusion: string | null; html_url: string };
      return { status: run.status, conclusion: run.conclusion, url: run.html_url };
    },
    pullOnBranch: async (branch) => {
      const [owner] = FIX_REPOSITORY.split("/");
      const pulls = (await repo(`/pulls?state=all&per_page=1&head=${encodeURIComponent(`${owner}:${branch}`)}`, "find the fix's pull request")) as {
        number: number;
        html_url: string;
      }[];
      const [pull] = pulls;
      return pull === undefined ? null : { number: pull.number, url: pull.html_url };
    },
    openFixPulls: async () => {
      const pulls = (await repo(`/issues?state=open&per_page=100&labels=${encodeURIComponent(FIX_LABEL)}`, "list the open fixes")) as {
        number: number;
        html_url: string;
        body: string | null;
        pull_request?: unknown;
      }[];
      return pulls
        .filter((pull) => pull.pull_request !== undefined)
        .map((pull) => ({ number: pull.number, url: pull.html_url, targets: targetsInMarker(pull.body) }));
    }
  };
}

export function fixVaultName(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const vault = env.VISUAL_REGRESSION_FIX_VAULT?.trim();
  return vault === undefined || vault === "" ? undefined : vault;
}

const globalForFixes = globalThis as unknown as { agentHubFixGitHub?: { vault: string; github: Promise<FixGitHub> } };

/**
 * The process's one client, made from the App's secrets the first time a page or a request needs it; `undefined` when
 * this deployment has no vault for them. A vault that refuses is not remembered, so granting it later needs no restart.
 */
export async function fixGitHub(
  env: Readonly<Record<string, string | undefined>> = process.env,
  read: ReadVaultSecret = readVaultSecret
): Promise<FixGitHub | undefined> {
  const vault = fixVaultName(env);
  if (vault === undefined) {
    return undefined;
  }
  if (globalForFixes.agentHubFixGitHub?.vault !== vault) {
    const github = (async () =>
      createFixGitHub({
        appId: await read({ vault, secret: FIX_APP_ID_SECRET }),
        privateKey: await read({ vault, secret: FIX_APP_KEY_SECRET })
      }))();
    globalForFixes.agentHubFixGitHub = { vault, github };
    github.catch(() => {
      if (globalForFixes.agentHubFixGitHub?.github === github) {
        globalForFixes.agentHubFixGitHub = undefined;
      }
    });
  }
  return await globalForFixes.agentHubFixGitHub.github;
}

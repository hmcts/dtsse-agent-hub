import { clientCredentialsToken } from "../reach.ts";
import type { RunSpec } from "../spec.ts";
import { withoutTrailingSlashes } from "../spec.ts";

/**
 * pip's data-management and account-management APIs, as the seeding and the clean-up call them: a client-credentials
 * token per API, and for most writes a requester who is a pip system admin, which the recording creates for itself
 * (seed.ts). The clients are ui-baseline's own: data-management is called as pip's account-management app, and
 * account-management as its publication-services app, as pip's own functional tests call them.
 */

/** The requester sent before the run has a system admin of its own. */
export const DEFAULT_REQUESTER_ID = "00000000-0000-4000-8000-000000000001";

export async function pipApiFor(spec: RunSpec, send: typeof fetch): Promise<PipApi> {
  const secrets = spec.secrets;
  const token = (clientId: string, clientSecret: string, scope: string, what: string) =>
    clientCredentialsToken(send, { tenant: secrets.pip_tenant, clientId, clientSecret, scope }, what);
  const tokens = {
    data: await token(
      secrets.pip_data_management_client_id,
      secrets.pip_data_management_client_secret,
      secrets.pip_data_management_scope,
      "pip data-management"
    ),
    account: await token(
      secrets.pip_account_management_client_id,
      secrets.pip_account_management_client_secret,
      secrets.pip_account_management_scope,
      "pip account-management"
    )
  };
  return pipApi({ data: spec.endpoints.pip_data_management, account: spec.endpoints.pip_account_management }, tokens, send);
}

export function pipApi(urls: Record<PipService, string>, tokens: Record<PipService, string>, send: typeof fetch, requesterId = DEFAULT_REQUESTER_ID): PipApi {
  const request = (service: PipService, endpoint: string, init: RawRequest = {}): Promise<Response> =>
    send(`${withoutTrailingSlashes(urls[service])}${endpoint}`, {
      method: init.method ?? "GET",
      headers: { ...(init.requester === false ? {} : { "x-requester-id": requesterId }), authorization: `Bearer ${tokens[service]}`, ...init.headers },
      body: init.body
    });

  return {
    request,
    requesterId,
    asRequester: (id) => pipApi(urls, tokens, send, id),
    json: async (service, endpoint, init = {}) => {
      const isForm = init.body instanceof FormData;
      const body = init.body === undefined || isForm || typeof init.body === "string" ? (init.body as BodyInit | undefined) : JSON.stringify(init.body);
      const response = await request(service, endpoint, {
        ...init,
        body,
        headers: { ...(body && !isForm ? { "content-type": "application/json" } : {}), ...init.headers }
      });
      const text = await response.text();
      if (!response.ok || text.includes('"ERRORED_ACCOUNTS":[{')) {
        throw new Error(`pip ${init.method ?? "GET"} ${endpoint} failed: ${response.status} ${text.slice(0, 300)}`);
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return text;
      }
    }
  };
}

/** What each API's `/info` says it was built from, for the baseline's provenance; no token is needed. */
export async function pipCommits(spec: RunSpec, send: typeof fetch): Promise<string> {
  const commit = async (url: string) => {
    try {
      const response = await send(`${withoutTrailingSlashes(url)}/info`);
      const info = (await response.json()) as { build?: { commit?: string } };
      return info.build?.commit?.slice(0, 8) ?? "unknown";
    } catch {
      return "unknown";
    }
  };
  return `pip-frontend@staging+pip-data-management@${await commit(spec.endpoints.pip_data_management)}+pip-account-management@${await commit(spec.endpoints.pip_account_management)}`;
}

export type PipService = "data" | "account";

export interface RawRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit;
  /** false to send no x-requester-id. */
  requester?: boolean;
}

/** A JSON request: an object body is sent as JSON, a form or a string as it is. */
export interface PipRequest extends Omit<RawRequest, "body"> {
  body?: unknown;
}

export interface PipApi {
  request: (service: PipService, endpoint: string, init?: RawRequest) => Promise<Response>;
  /** The JSON (or text) of a successful response; anything else throws. */
  json: (service: PipService, endpoint: string, init?: PipRequest) => Promise<unknown>;
  /** The pip user requests are made as. */
  requesterId: string;
  /** The same API, making requests as another pip user. */
  asRequester: (userId: string) => PipApi;
}

import type { PublicationMetadata } from "../fixtures/fixtures.ts";
import { clientCredentialsToken } from "../reach.ts";
import type { RunSpec } from "../spec.ts";
import { withoutTrailingSlashes } from "../spec.ts";

/**
 * CaTH AAT's API as a check calls it: test-support, which takes no token, to seed and remove courts, artefacts and
 * records, and the publication API, with the environment's client credentials, to publish lists as source systems do.
 */

/** A call to CaTH's API, giving back its JSON, or null for a 204. */
export type CathApi = (method: string, endpoint: string, body?: unknown) => Promise<unknown>;

export function cathApi(apiUrl: string, send: typeof fetch): CathApi {
  const base = withoutTrailingSlashes(apiUrl);
  return async (method, endpoint, body) => {
    const response = await send(`${base}${endpoint}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!response.ok) {
      throw new Error(`${method} ${endpoint} failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
    }
    return response.status === 204 ? null : response.json();
  };
}

/** A publication API token: client credentials for CaTH's own API client, scoped to itself. */
export function cathToken(spec: RunSpec, send: typeof fetch): Promise<string> {
  const { cath_tenant, cath_api_client_id, cath_api_client_secret } = spec.secrets;
  return clientCredentialsToken(
    send,
    { tenant: cath_tenant, clientId: cath_api_client_id, clientSecret: cath_api_client_secret, scope: cath_api_client_id },
    "CaTH's publication API"
  );
}

/** Publishes a list through CaTH's publication API, as a source system does. */
export async function publish(
  send: typeof fetch,
  apiUrl: string,
  token: string,
  publication: { locationId: number; listTypeName: string; metadata: PublicationMetadata; payload: Buffer }
): Promise<{ artefactId: string }> {
  const { metadata } = publication;
  const response = await send(`${withoutTrailingSlashes(apiUrl)}/publication`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-provenance": metadata.provenance,
      "x-court-id": String(publication.locationId),
      "x-type": metadata.type,
      "x-list-type": publication.listTypeName,
      "x-content-date": metadata.contentDate,
      "x-language": metadata.language,
      "x-sensitivity": metadata.sensitivity,
      "x-display-from": metadata.displayFrom,
      "x-display-to": metadata.displayTo
    },
    body: new Uint8Array(publication.payload)
  });
  if (!response.ok) {
    throw new Error(`publication API ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return (await response.json()) as { artefactId: string };
}

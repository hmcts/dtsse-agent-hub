import { DEV_OID_PREFIX, DEV_TENANT, parseIdentity } from "../agent-auth/dev.ts";
import { readSession, SESSION_COOKIE } from "../auth/session.ts";
import { AuthConfigurationError, authRequired, type Environment, sessionSecret } from "../auth/settings.ts";
import type { Identity } from "../users/identity.ts";

/**
 * Who is looking at the web UI, or making a write from it. The one answer every page, server action and the UI
 * stream use, read from the sealed session cookie and never from anything the browser sends as an argument.
 *
 * With `AUTH_DISABLED=true` (a preview, the pipeline's `-staging` release, `yarn dev`) nobody can sign in, so the
 * viewer is a fixed development identity instead. It is a real `user` row, so owning channels and sharing chats work
 * as they do signed in. Its oid is `dev-…` and its tenant `dev`: an Entra oid is a GUID, so a persona can never
 * be mistaken for a real person, and the agent API's `X-Dev-User` gets the same prefix, so it names a persona too.
 * `AUTH_DEV_USER` is the one deliberate exception: it acts as the real person it names.
 */

export class NotSignedIn extends Error {}

export const DEV_PERSONA_COOKIE = "ah_dev_persona";

const PERSONA = /^[a-z0-9][a-z0-9-]{0,31}$/;

const ANONYMOUS_PERSONA = "anonymous";

/**
 * A development identity. `persona` lets a second browser act as someone else while sign-in is off, which is what
 * a test of two people needs — a chat shared from one browser and read in the other; anything that is not a short
 * slug falls back to `anonymous`.
 */
export function devIdentity(persona: string | undefined = ANONYMOUS_PERSONA): Identity {
  const name = persona !== undefined && PERSONA.test(persona) ? persona : ANONYMOUS_PERSONA;
  return {
    oid: `${DEV_OID_PREFIX}${name}`,
    tid: DEV_TENANT,
    name: name === ANONYMOUS_PERSONA ? "Anonymous (sign-in disabled)" : `Dev ${name} (sign-in disabled)`,
    // `.invalid` is reserved and resolves nowhere, so a development identity's address never belongs to anybody.
    email: `${name}@dev.invalid`
  };
}

export type CookieReader = (name: string) => string | undefined;

/**
 * `AUTH_DEV_USER=<oid>|<name>|<email>`, read only while sign-in is off: act as a real person without Entra, so the UI
 * shows the agents their `az` token registered. The tenant is `ENTRA_TENANT_ID` when set, so it matches the `user`
 * row that registration wrote.
 */
function configuredDevUser(env: Environment = process.env): Identity | undefined {
  const value = env.AUTH_DEV_USER;
  if (value === undefined || value === "") {
    return undefined;
  }
  const identity = parseIdentity(value);
  if (identity === undefined) {
    throw new AuthConfigurationError("AUTH_DEV_USER must be <oid>|<name>|<email>, and the oid and name are required");
  }
  return { ...identity, tid: env.ENTRA_TENANT_ID || DEV_TENANT };
}

/**
 * Which model a person's virtual agents use. These two and no third.
 *
 * - `gateway` — Amazon Bedrock through the HMCTS AI Gateway, which authorises the owner's own relayed Azure sign-in,
 *   so there is no model credential for them to store at all.
 * - `own-licence` — a Claude licence of their own, whose token their pod signs in for and they paste back.
 */
export type ModelRoute = "gateway" | "own-licence";

export interface Viewer extends Identity {
  modelRoute: ModelRoute;
  /** Holds the `ActionLog.Reader` app role: may read every person's agent action log, not only their own. */
  actionLogReader: boolean;
}

/** A persona named `own-licence` or `own-licence-…` is on the own-licence route; every other one is on the gateway. */
const OWN_LICENCE_PERSONA = "own-licence";

/**
 * The one place a person's route is decided. Today the signal is the hub's own `AIGateway.User` app role, which is
 * what the session carries; whether that role is assigned to the gateway's Entra group is a separate question, and
 * swapping the signal for a group membership check is a change to this function alone.
 */
export function modelRouteFor(aiGateway: boolean): ModelRoute {
  return aiGateway ? "gateway" : "own-licence";
}

function named(persona: string, name: string): boolean {
  return persona === name || persona.startsWith(`${name}-`);
}

/**
 * A persona named `action-log-reader` or `action-log-reader-…` reads everybody's action log; every other one reads
 * only its own. Never in a production build: the pipeline's `-staging` release runs one with sign-in disabled, where
 * anyone may set the persona cookie, and the log there holds real people's actions. `AUTH_DEV_USER` is never a reader.
 */
const ACTION_LOG_READER_PERSONA = "action-log-reader";

function devActionLogReader(identity: Identity, env: Environment): boolean {
  return env.NODE_ENV !== "production" && named(identity.oid.slice(DEV_OID_PREFIX.length), ACTION_LOG_READER_PERSONA);
}

function devModelRoute(identity: Identity): ModelRoute {
  const persona = identity.oid.slice(DEV_OID_PREFIX.length);
  return named(persona, OWN_LICENCE_PERSONA) ? "own-licence" : "gateway";
}

/** The viewer, or `undefined` when nobody may be served: no session, a session that does not open, no secret. */
export async function viewerFrom(cookie: CookieReader, env: Environment = process.env): Promise<Viewer | undefined> {
  if (!authRequired(env)) {
    const configured = configuredDevUser(env);
    if (configured !== undefined) {
      return { ...configured, modelRoute: "gateway", actionLogReader: false };
    }
    const persona = devIdentity(cookie(DEV_PERSONA_COOKIE));
    return { ...persona, modelRoute: devModelRoute(persona), actionLogReader: devActionLogReader(persona, env) };
  }
  const secret = sessionSecret(env);
  if (secret === undefined) {
    return undefined;
  }
  const session = await readSession(cookie(SESSION_COOKIE), secret);
  if (session === undefined) {
    return undefined;
  }
  const { aiGateway, actionLogReader, ...identity } = session;
  return { ...identity, modelRoute: modelRouteFor(aiGateway), actionLogReader };
}

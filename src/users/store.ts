import { HttpError } from "../agent-api/http.ts";
import { likeLiteral } from "../store/like.ts";
import type { Database } from "../store/prisma.ts";
import type { Identity } from "./identity.ts";

/**
 * Records a person, or refreshes what we know of them.
 *
 * Called on every web sign-in, on every web read that resolves the viewer, when an agent registers, and on an agent
 * request made with a person's own delegated token. Not on a pod's: `agentRoute` calls this only when the caller is
 * not a launch token, because a launch token was looked up through its owner's existing `user` row and nothing the
 * pod sends should rewrite that row. Keep that guard — pod traffic is the bulk of a virtual agent's requests.
 *
 * The update is skipped unless something changed or the row is more than five minutes stale, so a heartbeat every 30
 * seconds is not a write every 30 seconds.
 */
export async function upsertUser(db: Database, identity: Identity): Promise<void> {
  const email = identity.email ?? null;
  await db.$executeRaw`
    INSERT INTO "user" (oid, tid, name, email)
    VALUES (${identity.oid}, ${identity.tid}, ${identity.name}, ${email})
    ON CONFLICT (oid) DO UPDATE
      SET tid = EXCLUDED.tid, name = EXCLUDED.name, email = EXCLUDED.email, last_seen_at = now()
      WHERE "user".last_seen_at < now() - interval '5 minutes'
         OR "user".tid IS DISTINCT FROM EXCLUDED.tid
         OR "user".name IS DISTINCT FROM EXCLUDED.name
         OR "user".email IS DISTINCT FROM EXCLUDED.email
  `;
}

export interface KnownUser {
  oid: string;
  name: string;
  email: string | null;
  tid: string;
}

/**
 * People the hub knows whose name starts a word with `query`, or whose address starts with it, nearest the start of
 * the name first. A search, never a list: `peopleLookup` in `src/access/rules.ts` is what decides that a query is
 * specific enough to answer at all and how many people one answer may carry.
 *
 * A word prefix rather than a substring, so "nor" finds Linus Norton without "or" finding everyone.
 */
export async function searchUsers(db: Database, query: string, limit: number): Promise<KnownUser[]> {
  const starts = `${likeLiteral(query)}%`;
  const word = `% ${likeLiteral(query)}%`;
  return await db.$queryRaw<KnownUser[]>`
    SELECT oid, name, email, tid
      FROM "user"
     WHERE lower(name) LIKE ${starts} OR lower(name) LIKE ${word} OR lower(coalesce(email, '')) LIKE ${starts}
     ORDER BY lower(name), oid
     LIMIT ${limit}
  `;
}

/**
 * The distinct people of a team `ownerOid` is setting, refusing anyone the hub has never seen and the owner, who is on
 * every team they own already. `what` names the thing the team is of, for the owner's refusal.
 */
export async function checkedTeam(db: Database, ownerOid: string, memberOids: readonly string[], what: string): Promise<string[]> {
  const wanted = [...new Set(memberOids)];
  if (wanted.includes(ownerOid)) {
    throw new HttpError(400, `the ${what}'s owner is on its team already`);
  }
  const known = await db.user.count({ where: { oid: { in: wanted } } });
  if (known !== wanted.length) {
    throw new HttpError(400, "someone named has not used the hub yet, so cannot be added");
  }
  return wanted;
}

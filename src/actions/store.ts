import { searchTerms } from "../assistant/search.ts";
import { clientPrisma } from "../store/client-namespace.ts";
import type { Prisma } from "../store/generated/client.js";
import type { Database, PrismaClient } from "../store/prisma.ts";
import type { NewAction } from "./schema.ts";

export interface ActionCaller {
  userOid: string;
  virtualAgentId: string | null;
}

/**
 * Stores a batch of actions for `caller` and returns how many were new. An action whose session and tool call the
 * person has already sent is skipped, so a client may resend a batch it is unsure arrived. No NOTIFY: nothing
 * listens for the log.
 */
export async function insertActions(prisma: PrismaClient, caller: ActionCaller, actions: readonly NewAction[]): Promise<number> {
  const [inserted] = await prisma.$queryRaw<{ accepted: number }[]>`
    WITH inserted AS (
      INSERT INTO agent_action (user_oid, virtual_agent_id, session_id, tool_use_id, tool_name, summary, input, is_error, cwd, repo, host, occurred_at)
      SELECT ${caller.userOid}, ${caller.virtualAgentId}::uuid, b.session_id, b.tool_use_id, b.tool_name, b.summary, b.input::jsonb, b.is_error, b.cwd,
             b.repo, b.host, b.occurred_at::timestamptz
        FROM unnest(
          ${actions.map((action) => action.session_id)}::text[],
          ${actions.map((action) => action.tool_use_id)}::text[],
          ${actions.map((action) => action.tool_name)}::text[],
          ${actions.map((action) => action.summary)}::text[],
          ${actions.map((action) => JSON.stringify(action.input))}::text[],
          ${actions.map((action) => action.is_error)}::boolean[],
          ${actions.map((action) => action.cwd)}::text[],
          ${actions.map((action) => action.repo)}::text[],
          ${actions.map((action) => action.host)}::text[],
          ${actions.map((action) => action.occurred_at.toISOString())}::text[]
        ) WITH ORDINALITY AS b(session_id, tool_use_id, tool_name, summary, input, is_error, cwd, repo, host, occurred_at, position)
       ORDER BY b.position
      ON CONFLICT (user_oid, session_id, tool_use_id) DO NOTHING
      RETURNING id
    )
    SELECT count(*)::int AS accepted FROM inserted
  `;
  return inserted?.accepted ?? 0;
}

export interface ActionRow {
  id: string;
  userOid: string;
  userName: string;
  userEmail: string | null;
  sessionId: string;
  toolUseId: string;
  toolName: string;
  summary: string;
  input: unknown;
  isError: boolean;
  cwd: string | null;
  repo: string | null;
  host: string | null;
  occurredAt: Date;
}

export interface ActionQuery {
  /** Only this person's actions; everybody's when absent. */
  userOid?: string;
  from: Date;
  to: Date;
  /** Every word, as a prefix, must be in the action's tool name, summary or repo. */
  q?: string;
  /** The last row of the page before: the page starts after it, going back in time. */
  before?: { occurredAt: Date; id: string };
  limit: number;
}

export interface ActionPage {
  rows: ActionRow[];
  more: boolean;
}

/**
 * The prefix tsquery for one typed word, which is put through the replacement the `search` column is built with
 * (`20270109090000_agent_action`) so that `pcs-api` finds what `pcs-api` was stored as. Quoted, so nothing typed is
 * read as tsquery syntax: several tokens out of one quoted string become a phrase and never an operator.
 */
function wordQuery(word: Prisma.Sql): Prisma.Sql {
  const { sql } = clientPrisma();
  return sql`to_tsquery('simple', quote_literal(${plainWords(word)}) || ':*')`;
}

function plainWords(word: Prisma.Sql): Prisma.Sql {
  const { sql } = clientPrisma();
  return sql`btrim(regexp_replace(${word}, '[^[:alnum:]]+', ' ', 'g'))`;
}

/** The terms with a word in them: one of punctuation alone has nothing for `wordQuery` to quote. */
async function usableTerms(db: Database, terms: readonly string[]): Promise<string[]> {
  if (terms.length === 0) {
    return [];
  }
  const { sql } = clientPrisma();
  const rows = await db.$queryRaw<{ term: string }[]>`
    SELECT term
      FROM unnest(${terms}::text[]) WITH ORDINALITY AS u(term, n)
     WHERE ${plainWords(sql`term`)} <> ''
     ORDER BY n
  `;
  return rows.map((row) => row.term);
}

/**
 * Actions from `from` up to but not including `to`, newest first, one page of `limit`. Paged by keyset on
 * `(occurred_at, id)`, so a page costs the same however far back it is, and a row stored while somebody pages
 * neither repeats nor drops one.
 *
 * A word is quoted before it becomes a tsquery, as the Assistant's chat search does, so nothing typed is read as
 * query syntax; a word the `simple` dictionary leaves empty is dropped, and a query of nothing but those matches
 * nothing. A blank query is no filter.
 */
export async function listActions(db: Database, { userOid, from, to, q, before, limit }: ActionQuery): Promise<ActionPage> {
  const { sql, join } = clientPrisma();
  const conditions = [sql`a.occurred_at >= ${from} AND a.occurred_at < ${to}`];
  if (userOid !== undefined) {
    conditions.push(sql`a.user_oid = ${userOid}`);
  }
  if (before !== undefined) {
    conditions.push(sql`(a.occurred_at, a.id) < (${before.occurredAt}, ${before.id}::bigint)`);
  }
  if (q !== undefined && q.trim() !== "") {
    const terms = await usableTerms(db, searchTerms(q));
    if (terms.length === 0) {
      return { rows: [], more: false };
    }
    for (const term of terms) {
      conditions.push(sql`a.search @@ ${wordQuery(sql`${term}::text`)}`);
    }
  }
  const rows = await db.$queryRaw<(Omit<ActionRow, "id"> & { id: bigint })[]>`
    SELECT a.id, a.user_oid AS "userOid", u.name AS "userName", u.email AS "userEmail", a.session_id AS "sessionId",
           a.tool_use_id AS "toolUseId", a.tool_name AS "toolName", a.summary, a.input, a.is_error AS "isError", a.cwd,
           a.repo, a.host, a.occurred_at AS "occurredAt"
      FROM agent_action a
      JOIN "user" u ON u.oid = a.user_oid
     WHERE ${join(conditions, " AND ")}
     ORDER BY a.occurred_at DESC, a.id DESC
     LIMIT ${limit + 1}
  `;
  return { rows: rows.slice(0, limit).map((row) => ({ ...row, id: row.id.toString() })), more: rows.length > limit };
}

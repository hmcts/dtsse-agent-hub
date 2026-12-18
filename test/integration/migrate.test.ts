import { createHash, randomBytes } from "node:crypto";
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordJiraExport } from "../../src/assistant/jira-store.ts";
import { resolveDatabaseUrl } from "../../src/store/database-url.ts";
import { PrismaClient } from "../../src/store/generated/client.js";
import { migrate, migrationsDirectory } from "../../src/store/migrate.ts";
import { isTypedPrompt, withoutIdeContext } from "../../src/transcripts/harness-turn.ts";

const BASE = resolveDatabaseUrl();

function urlFor(database: string): string {
  const url = new URL(BASE);
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * Unique per process, so two concurrent runs never create and drop one another's scratch databases mid-suite. It is
 * not derived from `DATABASE_URL`, which is this worker's own database and so already unique to the run: these are
 * databases beside it on the same server, named from scratch, and the uniqueness has to be their own.
 */
const RUN = `${process.pid.toString(36)}_${randomBytes(4).toString("hex")}`;

/** The namespace every scratch database this file creates sits in, shared with `SCRATCH_PATTERN` so the two cannot drift. */
const SCRATCH_PREFIX = "agent_hub_scratch";

/**
 * Every database this file creates is named through here. A fixed name looks harmless because the suite drops it
 * first, but a sibling run drops and recreates the same one mid-test: the symptoms are a `CREATE DATABASE` that
 * collides on `pg_database_datname_index`, or a query that fails because the other run's `afterAll` has just dropped
 * the database out from under it.
 */
function scratchDatabase(suffix: string): string {
  return `${SCRATCH_PREFIX}_${suffix}_${RUN}`;
}

const SCRATCH = scratchDatabase("migrate");

/** How long ago a scratch database must have been created before a later run treats it as abandoned and reclaims it. */
const ORPHAN_HOURS = 2;

/**
 * Every name `scratchDatabase` can produce: the namespace, any suffix at all, and a `RUN`. The suffix is deliberately
 * unconstrained, because a pattern that spelled out the suffixes this file happens to use today would silently stop
 * matching the day someone added another one — and a sweep that matches nothing looks exactly like a sweep with
 * nothing to do. The trailing `RUN` is what keeps a hand-made database out of it.
 */
const SCRATCH_PATTERN = `^${SCRATCH_PREFIX}_.+_[0-9a-z]+_[0-9a-f]{8}$`;

async function query<T extends pg.QueryResultRow>(database: string, statement: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: urlFor(database) });
  await client.connect();
  try {
    return (await client.query<T>(statement)).rows;
  } finally {
    await client.end();
  }
}

/** Every type whose name starts with `prefix`, with its labels in order, so a type left behind by a rebuild shows. */
async function enumLabels(database: string, prefix: string): Promise<{ type: string; labels: string }[]> {
  return await query(
    database,
    `SELECT t.typname AS type, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS labels
       FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname LIKE '${prefix}%' GROUP BY t.typname ORDER BY t.typname`
  );
}

/**
 * Applies the pending migrations while another transaction holds `table` in the weakest mode there is, which only
 * the ACCESS EXCLUSIVE lock `migration` takes waits for, and expects it to give up within its lock timeout, leaving
 * nothing in the ledger.
 */
async function expectLockTimeout(database: string, migration: string, table: string): Promise<void> {
  const holder = new pg.Client({ connectionString: urlFor(database) });
  await holder.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(`LOCK TABLE "${table}" IN ACCESS SHARE MODE`);
    const started = Date.now();

    await expect(migrate()).rejects.toThrow(`migration ${migration} failed: canceling statement due to lock timeout`);

    expect(Date.now() - started).toBeLessThan(15_000);
  } finally {
    await holder.query("ROLLBACK");
    await holder.end();
  }
  expect(await query(database, `SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '${migration}'`)).toEqual([]);
}

/**
 * Drops the scratch databases earlier runs abandoned. A per-run name is never reused, so a run killed between
 * `beforeAll` and `afterAll` would otherwise leave its databases on the server for good — the fixed names this file
 * used to use at least got reclaimed by the next run.
 *
 * Age — the mtime of `PG_VERSION`, which is written when the database is created — is the only safe evidence that a
 * database is finished with. Having no connection is not: `query` opens one per statement and closes it, so a
 * concurrent run's scratch database is idle most of the time, and dropping an idle one would recreate the cross-run
 * interference the per-run names exist to prevent. This runs before the file creates any of its own, so the window
 * only has to outlast a run of this file.
 *
 * Best-effort, because reading a database's age needs privileges the pipeline's user may not have, and leftover
 * clutter is not worth failing the suite over.
 */
async function dropAbandonedScratchDatabases(): Promise<void> {
  try {
    const abandoned = await query<{ datname: string }>(
      "postgres",
      `SELECT datname FROM pg_database
        WHERE datname ~ '${SCRATCH_PATTERN}'
          AND (pg_stat_file('base/' || oid || '/PG_VERSION')).modification < now() - make_interval(hours => ${ORPHAN_HOURS})`
    );
    for (const { datname } of abandoned) {
      await query("postgres", `DROP DATABASE IF EXISTS "${datname}"`);
    }
  } catch {
    // Nothing here is worth a failure: the suite's own databases do not depend on the sweep having run.
  }
}

beforeAll(async () => {
  await dropAbandonedScratchDatabases();
});

describe("migrate", () => {
  const original = process.env.DATABASE_URL;

  beforeAll(async () => {
    await query("postgres", `DROP DATABASE IF EXISTS "${SCRATCH}"`);
    await query("postgres", `CREATE DATABASE "${SCRATCH}"`);
    process.env.DATABASE_URL = urlFor(SCRATCH);
  });

  afterAll(async () => {
    if (original === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = original;
    }
    await query("postgres", `DROP DATABASE IF EXISTS "${SCRATCH}"`);
  });

  it("should create every table, with singular names, when the database is empty", async () => {
    expect((await migrate()).length).toBeGreaterThan(0);

    const tables = await query<{ table_name: string }>(
      SCRATCH,
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
    );
    expect(tables.map((row) => row.table_name)).toEqual([
      "_prisma_migrations",
      "agent",
      "agent_action",
      "agent_question",
      "assistant_conversation",
      "assistant_conversation_fork",
      "assistant_conversation_share",
      "assistant_deck",
      "assistant_deck_asset",
      "assistant_deck_build",
      "assistant_deck_version",
      "assistant_docmosis",
      "assistant_docmosis_asset",
      "assistant_docmosis_library",
      "assistant_docmosis_version",
      "assistant_document",
      "assistant_export_default",
      "assistant_folder",
      "assistant_lookup",
      "assistant_model_choice",
      "assistant_notify",
      "assistant_notify_version",
      "assistant_pod_job",
      "assistant_schedule",
      "assistant_scheduled_prompt",
      "assistant_scheduled_run",
      "assistant_template",
      "assistant_upload",
      "assistant_upload_part",
      "assistant_video",
      "assistant_welsh_file",
      "assistant_welsh_job",
      "bulk_scan_spec",
      "bulk_scan_spec_version",
      "channel",
      "credential",
      "delivery",
      "dev_credential_value",
      "feedback_comment",
      "feedback_link",
      "feedback_member",
      "feedback_mention",
      "feedback_project",
      "feedback_project_person",
      "feedback_recording",
      "feedback_recording_segment",
      "feedback_refinement",
      "feedback_refinement_thread",
      "feedback_scenario",
      "feedback_scenario_generation",
      "feedback_scenario_group",
      "feedback_scenario_run",
      "feedback_thread",
      "message",
      "message_tag",
      "message_topic",
      "orchestrator_lease",
      "subscription",
      "topic",
      "transcript_entry",
      "user",
      "virtual_agent",
      "virtual_agent_login",
      "visual_regression_fix",
      "visual_regression_member",
      "visual_regression_person",
      "visual_regression_run",
      "visual_regression_seed",
      "visual_regression_verification"
    ]);
  });

  it("should create the indexes the feed, the delivery replay and the owner lookups read", async () => {
    const indexes = await query<{ indexdef: string }>(SCRATCH, "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'");
    const definitions = indexes.map((row) => row.indexdef);

    expect(definitions).toContainEqual(expect.stringContaining("ON public.message_topic USING btree (topic_id, message_id)"));
    expect(definitions).toContainEqual(expect.stringContaining("ON public.delivery USING btree (agent_id, state)"));
    expect(definitions).toContainEqual(expect.stringContaining("ON public.agent USING btree (owner_oid)"));
  });

  it("should create the topic-count trigger as a deferred constraint trigger on both tables", async () => {
    const triggers = await query<{ table: string; deferrable: boolean; deferred: boolean }>(
      SCRATCH,
      `SELECT tgrelid::regclass::text AS table, tgdeferrable AS deferrable, tginitdeferred AS deferred
         FROM pg_trigger WHERE tgname = 'message_topic_count' ORDER BY 1`
    );

    expect(triggers).toEqual([
      { table: "message", deferrable: true, deferred: true },
      { table: "message_topic", deferrable: true, deferred: true }
    ]);
  });

  it("should apply nothing on a second run", async () => {
    expect(await migrate()).toEqual([]);
  });

  it("should record each migration in the ledger Prisma reads", async () => {
    const rows = await query<{ checksum: string; finished: boolean }>(
      SCRATCH,
      `SELECT checksum, finished_at IS NOT NULL AS finished FROM "_prisma_migrations"`
    );

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.finished).toBe(true);
      expect(row.checksum).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("should apply each migration once when several pods boot together", async () => {
    await query("postgres", `DROP DATABASE IF EXISTS "${SCRATCH}"`);
    await query("postgres", `CREATE DATABASE "${SCRATCH}"`);

    const runs = await Promise.all([migrate(), migrate(), migrate()]);

    expect(runs.flat().length).toBe((await query(SCRATCH, `SELECT 1 FROM "_prisma_migrations"`)).length);
  });

  it("should record the sha256 of each migration file as its checksum", async () => {
    const rows = await query<{ migration_name: string; checksum: string }>(SCRATCH, `SELECT migration_name, checksum FROM "_prisma_migrations"`);

    for (const row of rows) {
      const sql = await readFile(path.join(migrationsDirectory(), row.migration_name, "migration.sql"));
      expect(row.checksum).toBe(createHash("sha256").update(sql).digest("hex"));
    }
  });

  describe("when an applied migration's file has changed", () => {
    let directory: string;

    beforeEach(async () => {
      directory = await mkdtemp(path.join(tmpdir(), "agent-hub-migrations-"));
      await cp(migrationsDirectory(), directory, { recursive: true });
    });

    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    it("should fail naming the migration when its file no longer matches the ledger", async () => {
      const [first] = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      await appendFile(path.join(directory, first!, "migration.sql"), "\n-- edited after it was applied\n");

      await expect(migrate(directory)).rejects.toThrow(`migration ${first} has changed since it was applied`);
    });

    it("should apply no pending migration when an earlier one has changed", async () => {
      const [first] = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      await appendFile(path.join(directory, first!, "migration.sql"), "\n-- edited after it was applied\n");
      await mkdir(path.join(directory, "99991231000000_pending"));
      await writeFile(path.join(directory, "99991231000000_pending", "migration.sql"), "CREATE TABLE never_created (id INTEGER);\n");

      await expect(migrate(directory)).rejects.toThrow(/has changed since it was applied/);

      expect(await query(SCRATCH, "SELECT 1 FROM information_schema.tables WHERE table_name = 'never_created'")).toEqual([]);
    });
  });
});

describe("migrate waiting for the database", () => {
  const original = process.env.DATABASE_URL;

  afterAll(() => {
    if (original === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = original;
    }
  });

  it("should retry a refused connection while the database is still starting", async () => {
    process.env.DATABASE_URL = "postgresql://hmcts:hmcts@127.0.0.1:1/never_listening";
    let waits = 0;

    await expect(
      migrate(migrationsDirectory(), async () => {
        waits += 1;
        if (waits > 2) {
          throw new Error("stop waiting");
        }
      })
    ).rejects.toThrow();

    expect(waits).toBeGreaterThan(1);
  });

  it("should fail immediately when the database answers with a refusal of its own", async () => {
    process.env.DATABASE_URL = urlFor("no_such_database_here");
    const pause = vi.fn<(ms: number) => Promise<void>>();

    await expect(migrate(migrationsDirectory(), pause)).rejects.toThrow();

    expect(pause).not.toHaveBeenCalled();
  });
});

/**
 * An empty scratch database pointed at by `DATABASE_URL`, and a copy of `prisma/migrations/` with `migration` and
 * everything after it removed, so a test can migrate to the state just before it, seed rows, and then apply it.
 *
 * Registers its own `beforeAll`/`afterAll` against the calling `describe`, which is what lets one migration's test
 * read as the assertion it is. `earlier()` is a function because the directory does not exist until `beforeAll` runs.
 */
function migrationFixture(suffix: string, migration: string): { database: string; earlier: () => string } {
  const database = scratchDatabase(suffix);
  const original = process.env.DATABASE_URL;
  let earlier: string | undefined;

  beforeAll(async () => {
    await query("postgres", `DROP DATABASE IF EXISTS "${database}"`);
    await query("postgres", `CREATE DATABASE "${database}"`);
    process.env.DATABASE_URL = urlFor(database);
    earlier = await mkdtemp(path.join(tmpdir(), "agent-hub-migrations-"));
    await cp(migrationsDirectory(), earlier, { recursive: true });
    for (const name of await readdir(earlier)) {
      if (/^\d/.test(name) && name >= migration) {
        await rm(path.join(earlier, name), { recursive: true });
      }
    }
  });

  afterAll(async () => {
    if (original === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = original;
    }
    // Guarded because `beforeAll` may have thrown before assigning it: an `rm(undefined)` here would replace that
    // failure with a confusing `TypeError` and, worse, skip the `DROP DATABASE` below, leaking the scratch database
    // until the sweep's `ORPHAN_HOURS` are up.
    if (earlier !== undefined) {
      await rm(earlier, { recursive: true, force: true });
    }
    await query("postgres", `DROP DATABASE IF EXISTS "${database}"`);
  });

  return {
    database,
    earlier: () => earlier as string
  };
}

describe("the bedrock migration", () => {
  const MIGRATION = "20261009090000_bedrock";
  const { database: RENAME, earlier } = migrationFixture("migrate_bedrock", MIGRATION);

  it("should move existing gateway virtual agents to bedrock, and leave them back on gateway at head, when it is applied", async () => {
    await migrate(earlier());
    await query(RENAME, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      RENAME,
      `INSERT INTO "virtual_agent" (owner_oid, name, model_route) VALUES ('dev-alice', 'on-gateway', 'gateway'), ('dev-alice', 'own', 'own_licence')`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    // `migrate()` applies every migration from this one on, so what is asserted is the state at head rather than the
    // one this migration left: `20261107090000_bedrock_gone` moves the renamed row back to `gateway`, and
    // `20261120090000_credential_kind_rebuilt` and `20261121090000_virtual_agent_enums_rebuilt` take the value out of both
    // enums again. `20261201090000_microsoft_credential` adds `microsoft` to `credential_kind` after that, and `20270101090000_figma_credential` adds `figma`.
    const agents = await query<{ name: string; model_route: string }>(RENAME, `SELECT name, model_route::text FROM "virtual_agent" ORDER BY name`);
    expect(agents).toEqual([
      { name: "on-gateway", model_route: "gateway" },
      { name: "own", model_route: "own_licence" }
    ]);
    expect([...(await enumLabels(RENAME, "credential_kind")), ...(await enumLabels(RENAME, "model_route"))]).toEqual([
      { type: "credential_kind", labels: "github,azure,claude,jenkins,claude_md,git_identity,atlassian,microsoft,figma" },
      { type: "model_route", labels: "gateway,own_licence" }
    ]);
  });
});

describe("the bedrock-gone migration", () => {
  const MIGRATION = "20261107090000_bedrock_gone";
  const { database: GONE, earlier } = migrationFixture("migrate_bedrock_gone", MIGRATION);

  it("should move a bedrock agent to the gateway, bump its generations and delete the stored keys when it is applied", async () => {
    await migrate(earlier());
    await query(GONE, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      GONE,
      `INSERT INTO "virtual_agent" (owner_oid, name, model_route) VALUES ('dev-alice', 'assistant', 'bedrock'), ('dev-alice', 'own', 'own_licence')`
    );
    await query(
      GONE,
      `INSERT INTO "credential" (owner_oid, kind, secret_name, updated_via)
        VALUES ('dev-alice', 'bedrock', 'u-dev-alice-bedrock', 'web'), ('dev-alice', 'github', 'u-dev-alice-github', 'web')`
    );
    // A key was pasted rather than signed in for, so this row should never exist; seeded because one that did would
    // otherwise be left behind pointing at a kind the application no longer has.
    await query(
      GONE,
      `INSERT INTO "virtual_agent_login" (virtual_agent_id, kind, prompt, verification_uri, expires_at)
        SELECT id, 'bedrock', 'paste_code', 'https://example.invalid', now() + interval '1 hour'
          FROM "virtual_agent" WHERE name = 'assistant'`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    const agents = await query<{ name: string; model_route: string }>(GONE, `SELECT name, model_route::text FROM "virtual_agent" ORDER BY name`);
    expect(agents).toEqual([
      { name: "assistant", model_route: "gateway" },
      { name: "own", model_route: "own_licence" }
    ]);
    const credentials = await query<{ kind: string }>(GONE, `SELECT kind::text FROM "credential" ORDER BY kind::text`);
    expect(credentials).toEqual([{ kind: "github" }]);
    expect(await query(GONE, `SELECT 1 FROM "virtual_agent_login"`)).toEqual([]);
    // The orchestrator claims a row only when its generation is ahead of the one it last observed, so a pod already
    // running on the old route is re-applied onto the gateway rather than keeping the route in its environment.
    const moved = await query<{ generation: number; pod_generation: number }>(
      GONE,
      `SELECT generation, pod_generation FROM "virtual_agent" WHERE name = 'assistant'`
    );
    const untouched = await query<{ generation: number; pod_generation: number }>(
      GONE,
      `SELECT generation, pod_generation FROM "virtual_agent" WHERE name = 'own'`
    );
    expect(Number(moved[0]?.generation)).toBeGreaterThan(Number(untouched[0]?.generation));
    expect(Number(moved[0]?.pod_generation)).toBeGreaterThan(Number(untouched[0]?.pod_generation));
  });
});

describe("the assistant product list migration", () => {
  const MIGRATION = "20261025120000_assistant_product_list";
  const { database: REMAP, earlier } = migrationFixture("migrate_product", MIGRATION);

  it("should move conversations off the retired product and default new ones to general when it is applied", async () => {
    await migrate(earlier());
    await query(REMAP, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(REMAP, `INSERT INTO "virtual_agent" (owner_oid, name, model_route) VALUES ('dev-alice', 'assistant', 'own_licence')`);
    await query(
      REMAP,
      `INSERT INTO "assistant_conversation" (owner_oid, virtual_agent_id, title, product, product_history)
        SELECT 'dev-alice', id, t.title, t.product, t.history::jsonb FROM "virtual_agent",
          (VALUES ('left on other', 'other', '[{"product": "other", "at": "2026-10-21T09:00:00.000Z"}]'), ('on a product', 'ccd', '[]'))
            AS t (title, product, history)`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    await query(REMAP, `INSERT INTO "assistant_conversation" (owner_oid, virtual_agent_id, title) SELECT 'dev-alice', id, 'new' FROM "virtual_agent"`);
    const conversations = await query<{ title: string; product: string; product_history: unknown }>(
      REMAP,
      `SELECT title, product, product_history FROM "assistant_conversation" ORDER BY title`
    );
    expect(conversations).toEqual([
      // The history is an audit trail of what was picked, so the retired slug stays in it.
      { title: "left on other", product: "general", product_history: [{ product: "other", at: "2026-10-21T09:00:00.000Z" }] },
      { title: "new", product: "general", product_history: [] },
      { title: "on a product", product: "ccd", product_history: [] }
    ]);
  });
});

/**
 * The recovery half of the title-source migration, which is the part of this change people see: the chats their own
 * Claude Code sessions put in the Assistant were named `hmcts-25` after the session registry's handle, and the
 * sessions that were named worst of all have ended, so no better name is ever coming from their clients. Their
 * prompts are still here, and this is what reads them.
 *
 * The other half of what is under test is what it leaves alone. `name_source` cannot help a historical row — the
 * column it adds says `derived` for every session ever registered, renamed or not — so the only evidence is the
 * shape of the title, and a title it does not recognise as one of the client's own fallbacks keeps whatever it has.
 * Leaving a chat badly named can be put right later; overwriting a name somebody chose cannot.
 */
describe("the conversation title source migration", () => {
  const MIGRATION = "20261115090000_conversation_title_source";
  const { database: TITLES, earlier } = migrationFixture("migrate_titles", MIGRATION);

  it("should name a local chat carrying one of the client's handles after its first prompt, and leave every other title alone, when it is applied", async () => {
    await migrate(earlier());
    await query(TITLES, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(TITLES, `INSERT INTO "virtual_agent" (owner_oid, name, model_route) VALUES ('dev-alice', 'assistant', 'own_licence')`);
    // One session per chat. `stale` is the complaint itself: its client worked out a real name hours later and a
    // heartbeat stored it on the agent, while the chat kept the handle it was made with.
    await query(
      TITLES,
      `INSERT INTO "agent" (owner_oid, session_id, name) VALUES
        ('dev-alice', 'stale', 'fix-local-chat-titles'),
        ('dev-alice', 'session-id', 'hmcts-3e'),
        ('dev-alice', 'generated', 'local-chat-titles'),
        ('dev-alice', 'renamed', 'hdpi-9653-welsh'),
        ('dev-alice', 'silent', 'hmcts-99'),
        ('dev-alice', 'blank', 'hmcts-ab'),
        ('dev-alice', 'branch-named', 'update-the-db'),
        ('dev-alice', 'pod', 'assistant')`
    );
    await query(
      TITLES,
      `INSERT INTO "assistant_conversation" (owner_oid, agent_id, title)
        SELECT 'dev-alice', a.id, t.title
          FROM "agent" a
          JOIN (VALUES ('stale', 'hmcts-25'), ('session-id', 'a1b2c3d4'), ('generated', 'local-chat-titles'),
                       ('renamed', 'hdpi-9653-welsh'), ('silent', 'hmcts-99'), ('blank', NULL::text),
                       ('branch-named', 'update-the-db')) AS t (session_id, title)
            ON t.session_id = a.session_id`
    );
    await query(
      TITLES,
      `INSERT INTO "assistant_conversation" (owner_oid, virtual_agent_id, agent_id, title)
        SELECT 'dev-alice', v.id, a.id, 'what the person asked for' FROM "virtual_agent" v, "agent" a WHERE a.session_id = 'pod'`
    );
    await query(TITLES, `UPDATE "agent" a SET assistant_conversation_id = c.id FROM "assistant_conversation" c WHERE c.agent_id = a.id`);
    await query(
      TITLES,
      `INSERT INTO "transcript_entry" (agent_id, session_id, entry_key, role, content, redacted, occurred_at)
        SELECT a.id, a.session_id, t.entry_key, 'user'::transcript_role, t.content::jsonb, t.redacted, t.at::timestamptz
          FROM "agent" a
          JOIN (VALUES
                 ('stale', '1', '{"redacted": "azure-client-secret"}', true, '2026-11-14T09:00:00Z'),
                 ('stale', '2', '{"text": "  why can''t this user   see tasks? "}', false, '2026-11-14T09:01:00Z'),
                 ('stale', '3', '{"text": "and later, something else"}', false, '2026-11-14T09:02:00Z'),
                 ('session-id', '1', '{"text": "the prompt that names it"}', false, '2026-11-14T09:00:00Z'),
                 ('generated', '1', '{"text": "a prompt this chat is not named after"}', false, '2026-11-14T09:00:00Z'),
                 ('renamed', '1', '{"text": "look at the failing run on PR 2114"}', false, '2026-11-14T09:00:00Z'),
                 ('blank', '1', '{"text": "   "}', false, '2026-11-14T09:00:00Z'),
                 ('blank', '2', '{"text": "the first prompt with words in it"}', false, '2026-11-14T09:01:00Z'),
                 ('branch-named', '1', '{"text": "a prompt this chat must not be renamed to"}', false, '2026-11-14T09:00:00Z'),
                 ('pod', '1', '{"text": "the session reading the message back"}', false, '2026-11-14T09:00:00Z'))
               AS t (session_id, entry_key, content, redacted, at)
            ON t.session_id = a.session_id`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    const chats = await query<{ session_id: string; title: string | null; title_source: string }>(
      TITLES,
      `SELECT a.session_id, c.title, c.title_source FROM "assistant_conversation" c JOIN "agent" a ON a.id = c.agent_id ORDER BY a.session_id`
    );
    expect(chats).toEqual([
      // Its client reported no name at all, and its opening prompt is whitespace: the next one names it.
      { session_id: "blank", title: "the first prompt with words in it", title_source: "message" },
      // A /rename whose last segment is two hex characters fits the handle shape, and branch-style names do that, so
      // a tail that reads as a word or an abbreviation is refused. The handles this costs are `summariser-cwd-*`
      // background sessions; the names it saves are people's own.
      { session_id: "branch-named", title: "update-the-db", title_source: "message" },
      // A name Claude Code generated for the conversation reads exactly like a /rename, so it is left alone — and
      // what it is left with is a readable name rather than a handle, which is why that costs the person little.
      { session_id: "generated", title: "local-chat-titles", title_source: "message" },
      // Named after its first message when it was sent, and a chat with a pod is no business of this migration's.
      { session_id: "pod", title: "what the person asked for", title_source: "message" },
      // The name the person chose with /rename, which is the one thing this must not take away.
      { session_id: "renamed", title: "hdpi-9653-welsh", title_source: "message" },
      // The start of the session id, `agentName`'s last resort, which no person types as a title.
      { session_id: "session-id", title: "the prompt that names it", title_source: "message" },
      { session_id: "silent", title: "hmcts-99", title_source: "agent" },
      // The redacted prompt is passed over, the next one names the chat, and its whitespace is collapsed as a title's is.
      { session_id: "stale", title: "why can't this user see tasks?", title_source: "message" }
    ]);
    // Every session the hub already knew about is read as carrying a name its client worked out, because that is
    // all the column can say about a row written before it existed.
    expect(await query(TITLES, `SELECT DISTINCT name_source FROM "agent"`)).toEqual([{ name_source: "derived" }]);
    // A conversation made from here on says where its title came from, and both columns take nothing else: any
    // other value is a write site that forgot to decide, which would read as a title or a name nothing may replace.
    await query(TITLES, `INSERT INTO "assistant_conversation" (owner_oid, title) VALUES ('dev-alice', 'made at head')`);
    expect(await query(TITLES, `SELECT title_source FROM "assistant_conversation" WHERE title = 'made at head'`)).toEqual([{ title_source: "message" }]);
    await expect(query(TITLES, `UPDATE "assistant_conversation" SET title_source = 'guessed' WHERE title = 'made at head'`)).rejects.toThrow(/title_source/);
    await expect(query(TITLES, `UPDATE "agent" SET name_source = 'auto' WHERE session_id = 'stale'`)).rejects.toThrow(/name_source/);
  });
});

/**
 * The backfill of `first_content_at`, which decides which of the conversations already here the sidebar lists. Its
 * typed-prompt rule is a copy of `isTypedPrompt`'s three patterns, applied by Postgres, so every sample prompt here is
 * one chat and the chats the migration dates are held to the ones `isTypedPrompt` accepts: the samples are where the
 * two engines are most likely to part — whitespace outside ASCII, which `\s` means differently in each; newlines inside
 * an editor-context block, which `.` means differently in each; and a selection quoting its own closing tag, where a
 * lazy quantifier would stop in one and run on in the other.
 */
describe("the conversation first content migration", () => {
  const MIGRATION = "20261117090000_conversation_first_content";
  const { database: FIRSTS, earlier } = migrationFixture("migrate_firsts", MIGRATION);

  const IDE = "<ide_opened_file>The user opened the file /a/b.ts in the IDE.</ide_opened_file>";
  const SELECTION = "<ide_selection>const x = 1;\nconst y = <T>(a: T) => a;\n</ide_selection>";

  const SAMPLES = [
    "\u1680",
    "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a",
    "\u205f",
    "\u2005<command-name>/clear</command-name>",
    "\u1680<ide_selection>a</ide_selection>\u205f",
    "",
    "fix this",
    "   ",
    "\n\t\r\v\f",
    "\u00a0",
    "\u202f",
    "\ufeff",
    "\u3000\u2028\u2029",
    "\u0085",
    "\u180e",
    "\u200b",
    "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>",
    "<command-message>review</command-message>",
    "<command-args>x</command-args>",
    "<local-command-stdout>Set model to opus</local-command-stdout>",
    "<local-command-caveat>Caveat</local-command-caveat>",
    "<system-reminder>x</system-reminder>",
    "<task-notification><status>completed</status></task-notification>",
    "<bash-input>ls</bash-input>",
    "<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>",
    "<bash-stderr>no</bash-stderr>",
    "<user-prompt-submit-hook>x</user-prompt-submit-hook>",
    "[Request interrupted by user]",
    "[Request interrupted by user for tool use]",
    "Request interrupted by user",
    "  \n<command-name>/compact</command-name>",
    "\u00a0<bash-input>ls</bash-input>",
    "\ufeff<command-name>/clear</command-name>",
    "\u0085<command-name>/clear</command-name>",
    "why does <command-name> show up in titles?",
    "<command-name",
    "<COMMAND-NAME>/clear</COMMAND-NAME>",
    IDE,
    `${IDE}\n`,
    `${IDE}\u00a0\u3000`,
    `${IDE} fix this`,
    `${IDE}\n${SELECTION}\nfix this`,
    `${SELECTION}${IDE}`,
    `  ${IDE}  ${SELECTION}  `,
    `${IDE}<command-name>/clear</command-name>`,
    `${IDE}\n[Request interrupted by user]`,
    "<ide_selection>a</ide_selection> my words </ide_selection>",
    "<ide_selection>a</ide_selection><ide_selection>b</ide_selection></ide_selection>",
    "<ide_selection>a</ide_opened_file> b</ide_selection>",
    "<ide_selection>never closed",
    "<ide_selection></ide_selection>",
    "<ide_opened_file>x</ide_selection>",
    `fix this ${IDE}`,
    "\u00a0<ide_selection>a</ide_selection>",
    "\u0085<ide_selection>a</ide_selection>"
  ];

  async function seeded(statements: readonly [string, unknown[]][]): Promise<void> {
    const client = new pg.Client({ connectionString: urlFor(FIRSTS) });
    await client.connect();
    try {
      for (const [statement, values] of statements) {
        await client.query(statement, values);
      }
    } finally {
      await client.end();
    }
  }

  /** A chat on Alice's laptop, its session `session`, with one transcript entry when `role` is given. */
  function chat(session: string, entry?: { role: string; text?: string; redacted?: boolean; at?: string }): [string, unknown[]][] {
    return [
      [`INSERT INTO "agent" (owner_oid, session_id, name) VALUES ('dev-alice', $1, $1)`, [session]],
      [`INSERT INTO "assistant_conversation" (owner_oid, agent_id, title) SELECT 'dev-alice', id, session_id FROM "agent" WHERE session_id = $1`, [session]],
      [`UPDATE "agent" a SET assistant_conversation_id = c.id FROM "assistant_conversation" c WHERE c.agent_id = a.id AND a.session_id = $1`, [session]],
      ...(entry === undefined
        ? []
        : ([
            [
              `INSERT INTO "transcript_entry" (agent_id, session_id, entry_key, role, content, redacted, occurred_at)
                SELECT id, session_id, 'e1', $2::transcript_role, $3::jsonb, $4, $5::timestamptz FROM "agent" WHERE session_id = $1`,
              [
                session,
                entry.role,
                JSON.stringify(entry.text === undefined ? {} : { text: entry.text }),
                entry.redacted ?? false,
                entry.at ?? "2026-11-01T09:00:00Z"
              ]
            ]
          ] as [string, unknown[]][]))
    ];
  }

  async function dated(): Promise<Map<string, string | null>> {
    const rows = await query<{ session_id: string; first_content_at: Date | null }>(
      FIRSTS,
      `SELECT a.session_id, c.first_content_at FROM "assistant_conversation" c JOIN "agent" a ON a.id = c.agent_id`
    );
    return new Map(rows.map((row) => [row.session_id, row.first_content_at?.toISOString() ?? null]));
  }

  it("should date a chat whose only prompt isTypedPrompt accepts and leave the rest undated when it is applied to every sample", async () => {
    await migrate(earlier());
    await query(FIRSTS, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await seeded(SAMPLES.flatMap((text, index) => chat(`sample-${index}`, { role: "user", text })));

    expect((await migrate())[0]).toBe(MIGRATION);

    const firsts = await dated();
    expect(SAMPLES.map((text, index) => ({ text, dated: firsts.get(`sample-${index}`) !== null }))).toEqual(
      SAMPLES.map((text) => ({ text, dated: isTypedPrompt(text) }))
    );
  });

  it("should reach both verdicts and strip editor context from several samples when the samples are read by isTypedPrompt", () => {
    const verdicts = SAMPLES.map(isTypedPrompt);
    expect(verdicts.filter(Boolean).length).toBeGreaterThan(5);
    expect(verdicts.filter((typed) => !typed).length).toBeGreaterThan(5);
    expect(SAMPLES.filter((text) => withoutIdeContext(text) !== text.trim()).length).toBeGreaterThan(5);
  });
});

describe("the conversation first content migration on everything else a chat can hold", () => {
  const MIGRATION = "20261117090000_conversation_first_content";
  const { database: HELD, earlier } = migrationFixture("migrate_held", MIGRATION);

  it("should date each chat by the earliest thing in it and leave an empty or redacted one undated when it is applied", async () => {
    await migrate(earlier());
    await query(HELD, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      HELD,
      `INSERT INTO "agent" (owner_oid, session_id, name) VALUES
        ('dev-alice', 'empty', 'empty'), ('dev-alice', 'answered', 'answered'), ('dev-alice', 'tooled', 'tooled'),
        ('dev-alice', 'redacted', 'redacted'), ('dev-alice', 'messaged', 'messaged'), ('dev-alice', 'sent', 'sent'),
        ('dev-alice', 'asked', 'asked'), ('dev-alice', 'documented', 'documented'), ('dev-alice', 'forked', 'forked'),
        ('dev-alice', 'prompted', 'prompted'), ('dev-alice', 'cleared', 'cleared'), ('dev-alice', 'other', 'other')`
    );
    await query(
      HELD,
      `INSERT INTO "assistant_conversation" (owner_oid, agent_id, title)
        SELECT 'dev-alice', id, session_id FROM "agent" WHERE session_id <> 'other'`
    );
    await query(HELD, `UPDATE "agent" a SET assistant_conversation_id = c.id FROM "assistant_conversation" c WHERE c.agent_id = a.id`);
    await query(
      HELD,
      `INSERT INTO "message" (kind, author_oid, author_agent_id, target_agent_id, body, created_at)
        SELECT 'direct'::message_kind, 'dev-alice', o.id, t.id, 'hello', '2026-11-01T08:00:00Z'::timestamptz FROM "agent" o, "agent" t
         WHERE o.session_id = 'other' AND t.session_id = 'messaged'
        UNION ALL
        SELECT 'direct'::message_kind, 'dev-alice', s.id, o.id, 'over to you', '2026-11-01T07:00:00Z'::timestamptz FROM "agent" s, "agent" o
         WHERE s.session_id = 'sent' AND o.session_id = 'other'`
    );
    await query(
      HELD,
      // `occurred_at` is what the client claimed, here a year out, and `created_at` the hub's own receipt, which is
      // what a chat is dated by.
      `INSERT INTO "transcript_entry" (agent_id, session_id, entry_key, role, content, redacted, occurred_at, created_at)
        SELECT a.id, a.session_id, t.entry_key, t.role::transcript_role, t.content::jsonb, t.redacted, '2027-11-01T00:00:00Z', t.at::timestamptz
          FROM "agent" a
          JOIN (VALUES
                 ('answered', 'e1', 'assistant', '{"text":"Hello."}', false, '2026-11-01T09:00:00Z'),
                 ('answered', 'e2', 'user', '{"text":"later prompt"}', false, '2026-11-01T10:00:00Z'),
                 ('tooled', 'e1', 'tool_use', '{"id":"t","name":"Read","input":{}}', false, '2026-11-01T09:30:00Z'),
                 ('redacted', 'e1', 'user', '{"redacted":"aws-key"}', true, '2026-11-01T09:00:00Z'),
                 ('prompted', 'e1', 'user', '{"text":"<command-name>/clear</command-name>"}', false, '2026-11-01T02:00:00Z'),
                 ('prompted', 'e2', 'user', '{"text":"why is the claim stuck?"}', false, '2026-11-01T03:00:00Z'),
                 ('prompted', 'e3', 'user', '{"text":"and this one?"}', false, '2026-11-01T03:30:00Z'),
                 ('cleared', 'e1', 'user', '{"text":"<command-name>/clear</command-name>"}', false, '2026-11-01T02:00:00Z'),
                 ('messaged', 'e1', 'user', '{"text":"a later prompt"}', false, '2026-11-01T11:00:00Z'))
               AS t (session_id, entry_key, role, content, redacted, at)
            ON t.session_id = a.session_id
         ORDER BY t.at`
    );
    await query(
      HELD,
      `INSERT INTO "agent_question" (agent_id, session_id, tool_use_id, questions, asked_at)
        SELECT id, session_id, 'toolu_1', '[]'::jsonb, '2026-11-01T06:00:00Z' FROM "agent" WHERE session_id = 'asked'`
    );
    await query(
      HELD,
      `UPDATE "assistant_conversation" SET artefact_version = 2, artefact_markdown = '# Plan', artefact_updated_at = '2026-11-01T05:00:00Z'
        WHERE title = 'documented'`
    );
    await query(
      HELD,
      `UPDATE "assistant_conversation" SET forked_at = '2026-11-01T04:00:00Z', forked_thread = '[]'::jsonb, forked_from_owner_name = 'Bob'
        WHERE title = 'forked'`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    const rows = await query<{ title: string; first_content_at: Date | null }>(
      HELD,
      `SELECT title, first_content_at FROM "assistant_conversation" ORDER BY title`
    );
    expect(rows.map((row) => [row.title, row.first_content_at?.toISOString() ?? null])).toEqual([
      ["answered", "2026-11-01T09:00:00.000Z"],
      ["asked", "2026-11-01T06:00:00.000Z"],
      ["cleared", null],
      ["documented", "2026-11-01T05:00:00.000Z"],
      ["empty", null],
      ["forked", "2026-11-01T04:00:00.000Z"],
      ["messaged", "2026-11-01T08:00:00.000Z"],
      ["prompted", "2026-11-01T03:00:00.000Z"],
      ["redacted", null],
      ["sent", "2026-11-01T07:00:00.000Z"],
      ["tooled", "2026-11-01T09:30:00.000Z"]
    ]);
  });
});

describe("the agent chat removed migration", () => {
  const MIGRATION = "20261118090000_agent_chat_removed";
  const { database: REMOVED, earlier } = migrationFixture("migrate_chat_removed", MIGRATION);

  it("should leave every existing session able to be given a chat when it is applied", async () => {
    await migrate(earlier());
    await query(REMOVED, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(REMOVED, `INSERT INTO "agent" (owner_oid, session_id, name) VALUES ('dev-alice', 'laptop', 'laptop')`);

    expect((await migrate())[0]).toBe(MIGRATION);

    expect(await query<{ session_id: string; chat_removed_at: Date | null }>(REMOVED, `SELECT session_id, chat_removed_at FROM "agent"`)).toEqual([
      { session_id: "laptop", chat_removed_at: null }
    ]);
  });
});

describe("the index tidy migration", () => {
  const MIGRATION = "20261119090000_index_tidy";
  const { database: TIDY, earlier } = migrationFixture("migrate_index_tidy", MIGRATION);

  it("should fail within its lock timeout and record nothing when another transaction holds a table it drops an index of", async () => {
    await migrate(earlier());

    await expectLockTimeout(TIDY, MIGRATION, "virtual_agent");
  });

  it("should drop the two indexes a unique index answers when it is applied", async () => {
    await migrate(earlier());

    expect((await migrate())[0]).toBe(MIGRATION);

    const indexes = await query<{ indexname: string; indexdef: string }>(
      TIDY,
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('assistant_template', 'virtual_agent', 'transcript_entry') ORDER BY indexname`
    );
    const names = indexes.map((row) => row.indexname);
    expect(names).not.toContain("assistant_template_owner_idx");
    expect(names).not.toContain("virtual_agent_owner_oid_idx");
    expect(names).toContain("assistant_template_owner_name_key");
    expect(names).toContain("virtual_agent_owner_oid_name_key");
  });
});

describe("the credential kind rebuild migration", () => {
  const MIGRATION = "20261120090000_credential_kind_rebuilt";
  const { database: KINDS, earlier } = migrationFixture("migrate_credential_kind", MIGRATION);

  it("should fail within its lock timeout and record nothing when another transaction holds a table it rewrites", async () => {
    await migrate(earlier());

    await expectLockTimeout(KINDS, MIGRATION, "virtual_agent_login");
  });

  it("should delete every bedrock credential and sign-in and rebuild the type without the label when it is applied", async () => {
    await migrate(earlier());
    await query(KINDS, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(KINDS, `INSERT INTO "virtual_agent" (owner_oid, name, model_route) VALUES ('dev-alice', 'assistant', 'gateway')`);
    await query(
      KINDS,
      `INSERT INTO "credential" (owner_oid, kind, secret_name, updated_via)
        VALUES ('dev-alice', 'bedrock', 'u-dev-alice-bedrock', 'web'), ('dev-alice', 'github', 'u-dev-alice-github', 'web')`
    );
    await query(
      KINDS,
      `INSERT INTO "virtual_agent_login" (virtual_agent_id, kind, prompt, verification_uri, expires_at)
        SELECT id, kind, 'paste_code', 'https://example.invalid', now() + interval '1 hour'
          FROM "virtual_agent", (VALUES ('bedrock'::credential_kind), ('github'::credential_kind)) AS k (kind)`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    expect(await query(KINDS, `SELECT kind::text FROM "credential"`)).toEqual([{ kind: "github" }]);
    expect(await query(KINDS, `SELECT kind::text FROM "virtual_agent_login"`)).toEqual([{ kind: "github" }]);
    // At head, as `migrate()` applies every migration from this one on: the rebuilt type, without `bedrock`, then the
    // `microsoft` that `20261201090000_microsoft_credential` adds and the `figma` that `20270101090000_figma_credential` adds.
    expect(await enumLabels(KINDS, "credential_kind")).toEqual([
      { type: "credential_kind", labels: "github,azure,claude,jenkins,claude_md,git_identity,atlassian,microsoft,figma" }
    ]);
  });
});

describe("the virtual agent enums rebuild migration", () => {
  const MIGRATION = "20261121090000_virtual_agent_enums_rebuilt";
  const { database: AGENTS, earlier } = migrationFixture("migrate_agent_enums", MIGRATION);

  it("should fail within its lock timeout and record nothing when another transaction holds a table it rewrites", async () => {
    await migrate(earlier());

    await expectLockTimeout(AGENTS, MIGRATION, "virtual_agent");
  });

  it("should move every agent off the retired route and stop reasons and rebuild both types without them when it is applied", async () => {
    await migrate(earlier());
    await query(AGENTS, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      AGENTS,
      `INSERT INTO "virtual_agent" (owner_oid, name, model_route, desired, stop_reason)
        VALUES ('dev-alice', 'bedrock', 'bedrock', 'running', NULL), ('dev-alice', 'quota', 'gateway', 'stopped', 'quota'),
               ('dev-alice', 'expired', 'gateway', 'stopped', 'expired'), ('dev-alice', 'evening', 'own_licence', 'stopped', 'evening')`
    );
    const [before] = await query<{ generation: number }>(AGENTS, `SELECT generation FROM "virtual_agent" WHERE name = 'bedrock'`);

    expect((await migrate())[0]).toBe(MIGRATION);

    const agents = await query<{ name: string; model_route: string; stop_reason: string | null; generation: number }>(
      AGENTS,
      `SELECT name, model_route::text, stop_reason::text, generation FROM "virtual_agent" ORDER BY name`
    );
    expect(agents.map(({ generation: _, ...agent }) => agent)).toEqual([
      { name: "bedrock", model_route: "gateway", stop_reason: null },
      { name: "evening", model_route: "own_licence", stop_reason: "evening" },
      { name: "expired", model_route: "gateway", stop_reason: null },
      { name: "quota", model_route: "gateway", stop_reason: null }
    ]);
    expect(Number(agents[0]?.generation)).toBe(Number(before?.generation) + 1);
    expect([...(await enumLabels(AGENTS, "model_route")), ...(await enumLabels(AGENTS, "virtual_agent_stop_reason"))]).toEqual([
      { type: "model_route", labels: "gateway,own_licence" },
      { type: "virtual_agent_stop_reason", labels: "user,idle,evening,failed,awaiting_owner" }
    ]);
  });
});

describe("the unread columns migration", () => {
  const MIGRATION = "20261122090000_unread_columns_released";
  const { database: UNREAD, earlier } = migrationFixture("migrate_unread_columns", MIGRATION);

  it("should fail within its lock timeout and record nothing when another transaction holds a table it drops a constraint of", async () => {
    await migrate(earlier());

    await expectLockTimeout(UNREAD, MIGRATION, "agent_question");
  });

  it("should accept a delivered delivery with no delivered_at, and drop the answer message key, when it is applied", async () => {
    await migrate(earlier());

    expect((await migrate())[0]).toBe(MIGRATION);

    await query(UNREAD, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(UNREAD, `INSERT INTO "agent" (owner_oid, session_id, name) VALUES ('dev-alice', 'laptop', 'laptop')`);
    await query(UNREAD, `INSERT INTO "message" (kind, author_oid, target_agent_id, body) SELECT 'direct', 'dev-alice', id, 'hello' FROM "agent"`);
    await query(UNREAD, `INSERT INTO "delivery" (message_id, agent_id, state) SELECT m.id, a.id, 'delivered' FROM "message" m, "agent" a`);

    expect(await query(UNREAD, `SELECT state::text, delivered_at FROM "delivery"`)).toEqual([{ state: "delivered", delivered_at: null }]);
    expect(await query(UNREAD, `SELECT conname FROM pg_constraint WHERE conname = 'agent_question_answer_message_id_fkey'`)).toEqual([]);
  });
});

/**
 * The sweep's pattern and the name generator have to agree, and nothing else in the suite would notice if they
 * stopped: an unswept name leaks silently, and `dropAbandonedScratchDatabases` swallows its own errors by design.
 */
describe("the assistant document migration", () => {
  const MIGRATION = "20261211090000_assistant_document";
  const { database: DOCUMENTS, earlier } = migrationFixture("migrate_assistant_document", MIGRATION);
  const PENDING = "5b0e7c1a-1111-4222-8333-444455556666";

  it("should give each conversation with a document or an export one primary document carrying both, and leave an empty one with none, when it is applied", async () => {
    await migrate(earlier());
    await query(DOCUMENTS, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      DOCUMENTS,
      `INSERT INTO "assistant_conversation" (owner_oid, title, artefact_title, artefact_markdown, artefact_version, artefact_updated_by,
         artefact_updated_at, jira_export_id, jira_project, jira_status, jira_requested_at, confluence_status, confluence_page_id,
         confluence_space_key, confluence_space_id, confluence_parent_id)
       VALUES ('dev-alice', 'written', 'Plan', '# Plan', 3, 'user', now(), '${PENDING}', 'VIBE', 'pending', now(), 'done', '300000001',
         'CCD', '280952876', '280959611'),
              ('dev-alice', 'empty', NULL, '', 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    const documents = await query<Record<string, unknown>>(
      DOCUMENTS,
      `SELECT c.title AS conversation, d.kind, d.title, d.markdown, d.version, d.updated_by, d.jira_export_id::text AS jira_export_id,
              d.jira_status, d.confluence_page_id
         FROM "assistant_document" d JOIN "assistant_conversation" c ON c.id = d.conversation_id`
    );
    expect(documents).toEqual([
      {
        conversation: "written",
        kind: "document",
        title: "Plan",
        markdown: "# Plan",
        version: 3,
        updated_by: "user",
        jira_export_id: PENDING,
        jira_status: "pending",
        confluence_page_id: "300000001"
      }
    ]);
  });

  it("should record a report the pod makes after it is applied for an export claimed before it", async () => {
    const [conversation] = await query<{ id: string; virtual_agent_id: string | null; owner_oid: string }>(
      DOCUMENTS,
      `SELECT id::text AS id, virtual_agent_id, owner_oid FROM "assistant_conversation" WHERE title = 'written'`
    );
    const pool = new pg.Pool({ connectionString: urlFor(DOCUMENTS) });
    const client = new PrismaClient({ adapter: new PrismaPg(pool) });
    try {
      await recordJiraExport(
        client,
        { id: conversation!.id, virtualAgentId: conversation!.virtual_agent_id, ownerOid: conversation!.owner_oid },
        {
          export_id: PENDING,
          key: "VIBE-12"
        }
      );
    } finally {
      await client.$disconnect();
      await pool.end();
    }

    expect(await query(DOCUMENTS, `SELECT jira_status, jira_key FROM "assistant_document"`)).toEqual([{ jira_status: "done", jira_key: "VIBE-12" }]);
  });
});

describe("the assistant items migration's Notify templates", () => {
  const MIGRATION = "20261212090000_assistant_items";
  const { database: ITEMS, earlier } = migrationFixture("migrate_items_notify", MIGRATION);

  const version = (conversation: string, number: number, extra: { name?: string; by?: string } = {}) =>
    `INSERT INTO "assistant_notify_version" (conversation_id, version, revision, product, template_id, service_id, type, name, subject, body,
       notify_version, notify_subject, notify_body, data, by)
     SELECT id, ${number}, 0, 'pcs', gen_random_uuid(), gen_random_uuid(), 'email', '${extra.name ?? "Claim received"}', 'Claim', 'Dear ((name))',
       4, 'Claim', 'Dear ((name))', '{}'::jsonb, '${extra.by ?? "agent"}' FROM "assistant_conversation" WHERE title = '${conversation}'`;

  it("should make each conversation's Notify template its one primary template, with its versions, and leave a conversation with none alone, when it is applied", async () => {
    await migrate(earlier());
    await query(ITEMS, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      ITEMS,
      `INSERT INTO "assistant_conversation" (owner_oid, title, notify_version, notify_revision, notify_name, notify_updated_by, notify_updated_at)
       VALUES ('dev-alice', 'templated', 2, 1, 'Claim received', 'user', now()), ('dev-alice', 'bare', 0, 0, NULL, NULL, NULL)`
    );
    await query(ITEMS, version("templated", 1));
    await query(ITEMS, version("templated", 2, { by: "user" }));

    expect((await migrate())[0]).toBe(MIGRATION);

    expect(
      await query(
        ITEMS,
        `SELECT c.title, n.version, n.revision, n.name, n.updated_by FROM "assistant_notify" n JOIN "assistant_conversation" c ON c.id = n.conversation_id`
      )
    ).toEqual([{ title: "templated", version: 2, revision: 1, name: "Claim received", updated_by: "user" }]);
    expect(
      await query(
        ITEMS,
        `SELECT v.version FROM "assistant_notify_version" v JOIN "assistant_notify" n ON n.id = v.item_id AND n.conversation_id = v.conversation_id ORDER BY v.version`
      )
    ).toEqual([{ version: 1 }, { version: 2 }]);
  });

  it("should key versions on the template, so a second template of a conversation has a version 1 of its own, once it is applied", async () => {
    await query(
      ITEMS,
      `INSERT INTO "assistant_notify" (conversation_id, version, name, updated_by) SELECT id, 1, 'Second', 'agent' FROM "assistant_conversation" WHERE title = 'templated'`
    );
    await query(
      ITEMS,
      `INSERT INTO "assistant_notify_version" (conversation_id, item_id, version, revision, product, template_id, service_id, type, name, subject, body,
         notify_version, notify_subject, notify_body, data, by)
       SELECT conversation_id, id, 1, 0, 'pcs', gen_random_uuid(), gen_random_uuid(), 'email', 'Second', 'S', 'B', 1, 'S', 'B', '{}'::jsonb, 'agent'
         FROM "assistant_notify" WHERE name = 'Second'`
    );

    expect(await query(ITEMS, `SELECT count(*)::int AS n FROM "assistant_notify_version" WHERE version = 1`)).toEqual([{ n: 2 }]);
    await query(ITEMS, `DELETE FROM "assistant_notify" WHERE name = 'Second'`);
    expect(await query(ITEMS, `SELECT count(*)::int AS n FROM "assistant_notify_version"`)).toEqual([{ n: 2 }]);
    await query(ITEMS, `DELETE FROM "assistant_conversation" WHERE title = 'templated'`);
    expect(await query(ITEMS, `SELECT count(*)::int AS n FROM "assistant_notify_version"`)).toEqual([{ n: 0 }]);
  });
});

describe("the assistant items migration's decks", () => {
  const MIGRATION = "20261212090000_assistant_items";
  const { database: DECKS, earlier } = migrationFixture("migrate_items_deck", MIGRATION);
  const OUTLINE = `'{"title":"Plan","slides":[]}'::jsonb`;
  const version = (conversation: string, number: number, by = "agent") =>
    `INSERT INTO "assistant_deck_version" (conversation_id, version, outline, by, pptx)
     SELECT id, ${number}, ${OUTLINE}, '${by}', ${number === 2 ? "'\\x504b0304'::bytea" : "NULL"} FROM "assistant_conversation" WHERE title = '${conversation}'`;

  it("should make each conversation's deck its one primary deck, with its versions and its builds, and leave a conversation with none alone, when it is applied", async () => {
    await migrate(earlier());
    await query(DECKS, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      DECKS,
      `INSERT INTO "assistant_conversation" (owner_oid, title, deck_version, deck_revision, deck_title, deck_updated_by, deck_updated_at)
       VALUES ('dev-alice', 'decked', 2, 4, 'Plan', 'user', now()), ('dev-alice', 'bare', 0, 0, NULL, NULL, NULL)`
    );
    await query(DECKS, version("decked", 1));
    await query(DECKS, version("decked", 2, "user"));
    await query(
      DECKS,
      `INSERT INTO "assistant_deck_build" (conversation_id, version, status, error, finished_at)
       SELECT id, 1, 'failed', 'no', now() FROM "assistant_conversation" WHERE title = 'decked'`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    expect(
      await query(
        DECKS,
        `SELECT c.title AS conversation, d.version, d.revision, d.title, d.updated_by FROM "assistant_deck" d JOIN "assistant_conversation" c ON c.id = d.conversation_id`
      )
    ).toEqual([{ conversation: "decked", version: 2, revision: 4, title: "Plan", updated_by: "user" }]);
    expect(
      await query(
        DECKS,
        `SELECT v.version, v.pptx IS NOT NULL AS pptx FROM "assistant_deck_version" v JOIN "assistant_deck" d ON d.id = v.item_id AND d.conversation_id = v.conversation_id ORDER BY v.version`
      )
    ).toEqual([
      { version: 1, pptx: false },
      { version: 2, pptx: true }
    ]);
    expect(
      await query(DECKS, `SELECT b.version FROM "assistant_deck_build" b JOIN "assistant_deck" d ON d.id = b.item_id AND d.conversation_id = b.conversation_id`)
    ).toEqual([{ version: 1 }]);
  });

  it("should key versions on the deck, so a second deck of a conversation has a version 1 of its own, and take them with the deck, once it is applied", async () => {
    await query(
      DECKS,
      `INSERT INTO "assistant_deck" (conversation_id, version, title, updated_by) SELECT id, 1, 'Second', 'agent' FROM "assistant_conversation" WHERE title = 'decked'`
    );
    await query(
      DECKS,
      `INSERT INTO "assistant_deck_version" (conversation_id, item_id, version, outline, by)
       SELECT conversation_id, id, 1, ${OUTLINE}, 'agent' FROM "assistant_deck" WHERE title = 'Second'`
    );

    expect(await query(DECKS, `SELECT count(*)::int AS n FROM "assistant_deck_version" WHERE version = 1`)).toEqual([{ n: 2 }]);
    await query(DECKS, `DELETE FROM "assistant_deck" WHERE title = 'Second'`);
    expect(await query(DECKS, `SELECT count(*)::int AS n FROM "assistant_deck_version"`)).toEqual([{ n: 2 }]);
    await query(DECKS, `DELETE FROM "assistant_conversation" WHERE title = 'decked'`);
    expect(await query(DECKS, `SELECT count(*)::int AS n FROM "assistant_deck_version"`)).toEqual([{ n: 0 }]);
  });

  it("should allow one pending build of a version for each deck, and refuse a second for the same deck, once it is applied", async () => {
    await query(DECKS, `INSERT INTO "assistant_conversation" (owner_oid, title) VALUES ('dev-alice', 'builds')`);
    const decks = await query<{ id: string; conversation_id: string }>(
      DECKS,
      `INSERT INTO "assistant_deck" (conversation_id, version, title, updated_by)
       SELECT id, 1, d.title, 'agent' FROM "assistant_conversation", (VALUES ('One'), ('Two')) d (title) WHERE "assistant_conversation".title = 'builds'
       RETURNING id::text, conversation_id::text`
    );
    const pending = (deck: { id: string; conversation_id: string }) =>
      query(DECKS, `INSERT INTO "assistant_deck_build" (item_id, conversation_id, version) VALUES ('${deck.id}', '${deck.conversation_id}', 1)`);

    await pending(decks[0]!);
    await pending(decks[1]!);

    await expect(pending(decks[0]!)).rejects.toThrow(/assistant_deck_build_pending_key/);
  });
});

describe("the assistant items migration's Docmosis templates", () => {
  const MIGRATION = "20261212090000_assistant_items";
  const { database: TEMPLATES, earlier } = migrationFixture("migrate_items_docmosis", MIGRATION);
  const SHA = "a".repeat(64);

  const version = (conversation: string, number: number, extra: { by?: string; name?: string } = {}) =>
    `INSERT INTO "assistant_docmosis_version" (conversation_id, version, revision, name, docx_sha256, schema, data, by)
     SELECT id, ${number}, 0, '${extra.name ?? "Claim form"}', '${SHA}', '{}'::jsonb, '{}'::jsonb, '${extra.by ?? "agent"}'
       FROM "assistant_conversation" WHERE title = '${conversation}'`;

  it("should make each conversation's Docmosis template its one primary template, with its versions and PDF state, and leave a conversation with none alone, when it is applied", async () => {
    await migrate(earlier());
    await query(TEMPLATES, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      TEMPLATES,
      `INSERT INTO "assistant_conversation" (owner_oid, title, docmosis_version, docmosis_revision, docmosis_name, docmosis_updated_by, docmosis_updated_at, docmosis_pdf_state)
       VALUES ('dev-alice', 'templated', 2, 1, 'Claim form', 'user', now(), 'ready'), ('dev-alice', 'bare', 0, 0, NULL, NULL, NULL, 'pending')`
    );
    await query(
      TEMPLATES,
      `INSERT INTO "assistant_docmosis_asset" (conversation_id, sha256, bytes) SELECT id, '${SHA}', '\\x504b0304' FROM "assistant_conversation" WHERE title = 'templated'`
    );
    await query(TEMPLATES, version("templated", 1));
    await query(TEMPLATES, version("templated", 2, { by: "user" }));

    expect((await migrate())[0]).toBe(MIGRATION);

    expect(
      await query(
        TEMPLATES,
        `SELECT c.title, d.version, d.revision, d.name, d.updated_by, d.pdf_state FROM "assistant_docmosis" d JOIN "assistant_conversation" c ON c.id = d.conversation_id`
      )
    ).toEqual([{ title: "templated", version: 2, revision: 1, name: "Claim form", updated_by: "user", pdf_state: "ready" }]);
    expect(
      await query(
        TEMPLATES,
        `SELECT v.version FROM "assistant_docmosis_version" v JOIN "assistant_docmosis" d ON d.id = v.item_id AND d.conversation_id = v.conversation_id ORDER BY v.version`
      )
    ).toEqual([{ version: 1 }, { version: 2 }]);
    expect(await query(TEMPLATES, `SELECT count(*)::int AS count FROM "assistant_docmosis_asset"`)).toEqual([{ count: 1 }]);
  });

  it("should let a conversation hold a second template whose versions start at 1 again, and delete its versions with it", async () => {
    await query(
      TEMPLATES,
      `INSERT INTO "assistant_docmosis" (conversation_id, version, name, updated_by) SELECT id, 1, 'Order', 'agent' FROM "assistant_conversation" WHERE title = 'templated'`
    );
    const [second] = await query<{ id: string }>(TEMPLATES, `SELECT id::text AS id FROM "assistant_docmosis" WHERE name = 'Order'`);
    await query(
      TEMPLATES,
      `INSERT INTO "assistant_docmosis_version" (conversation_id, item_id, version, name, docx_sha256, schema, data, by)
       SELECT conversation_id, id, 1, 'Order', '${SHA}', '{}'::jsonb, '{}'::jsonb, 'agent' FROM "assistant_docmosis" WHERE id = '${second?.id}'`
    );

    await query(TEMPLATES, `DELETE FROM "assistant_docmosis" WHERE id = '${second?.id}'`);

    expect(await query(TEMPLATES, `SELECT count(*)::int AS count FROM "assistant_docmosis_version"`)).toEqual([{ count: 2 }]);
  });
});

describe("the conversation item columns migration", () => {
  const MIGRATION = "20261213090000_drop_conversation_item_columns";
  const { database: DROPPED, earlier } = migrationFixture("migrate_drop_item_columns", MIGRATION);

  it("should drop the document, export, deck, Docmosis and Notify columns and keep the conversation and its items, when it is applied", async () => {
    await migrate(earlier());
    await query(DROPPED, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      DROPPED,
      `INSERT INTO "assistant_conversation" (owner_oid, title, artefact_version, jira_status, jira_requested_at, deck_version)
       VALUES ('dev-alice', 'written', 1, 'pending', now(), 1)`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    expect(
      await query(
        DROPPED,
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'assistant_conversation' AND column_name ~ '^(artefact|jira|github|confluence|deck|docmosis|notify)_'`
      )
    ).toEqual([]);
    expect(await query(DROPPED, `SELECT title FROM "assistant_conversation"`)).toEqual([{ title: "written" }]);
  });
});

describe("the visual regression fixed comparison migration", () => {
  const MIGRATION = "20270108090000_visual_regression_fixed_comparison";
  const { database: FIXED, earlier } = migrationFixture("migrate_vr_fixed", MIGRATION);

  it("should drop the set-ups, drafting, secrets and sign-in services, move ticket and journey scopes to everything, and add the seeds, when it is applied", async () => {
    await migrate(earlier());
    await query(FIXED, `INSERT INTO "user" (oid, tid, name) VALUES ('dev-alice', 'dev', 'Alice')`);
    await query(
      FIXED,
      `INSERT INTO "visual_regression_verification" (owner_oid, name, reference_url, target_url, scope, scope_value, secrets, sign_in_origins, vault_secrets)
       VALUES ('dev-alice', 'ticket', 'https://pip-frontend.test.platform.hmcts.net', 'https://cath.aat.platform.hmcts.net', 'ticket', '743', 'sealed',
               '{https://idam-web-public.aat.platform.hmcts.net}', '{"cft_password": {"vault": "cath-bootstrap-aat", "secret": "x"}}'),
              ('dev-alice', 'journey', 'https://pip-frontend.test.platform.hmcts.net', 'https://cath.aat.platform.hmcts.net', 'journey', 'subscription-basket', NULL, '{}', '{}'),
              ('dev-alice', 'lists', 'https://pip-frontend.test.platform.hmcts.net', 'https://cath.aat.platform.hmcts.net', 'list-type', 'CIVIL_DAILY_CAUSE_LIST', NULL, '{}', '{}')`
    );
    await query(
      FIXED,
      `INSERT INTO "visual_regression_setup" (verification_id, version, content, saved_by_oid) SELECT id, 1, '{}'::jsonb, 'dev-alice' FROM "visual_regression_verification"`
    );
    await query(FIXED, `UPDATE "visual_regression_verification" SET setup_version = 1`);
    await query(
      FIXED,
      `INSERT INTO "visual_regression_run" (verification_id, kind, started_by_oid, reference_url, target_url, scope, scope_value, setup_version)
       SELECT id, 'baseline', 'dev-alice', reference_url, target_url, scope, scope_value, 1 FROM "visual_regression_verification"`
    );

    expect((await migrate())[0]).toBe(MIGRATION);

    const scopes = `SELECT name AS who, scope, scope_value FROM "visual_regression_verification" ORDER BY name`;
    expect(await query(FIXED, scopes)).toEqual([
      { who: "journey", scope: "all", scope_value: null },
      { who: "lists", scope: "list-type", scope_value: "CIVIL_DAILY_CAUSE_LIST" },
      { who: "ticket", scope: "all", scope_value: null }
    ]);
    expect(
      await query(
        FIXED,
        `SELECT v.name AS who, r.scope, r.scope_value FROM "visual_regression_run" r JOIN "visual_regression_verification" v ON v.id = r.verification_id ORDER BY v.name`
      )
    ).toEqual([
      { who: "journey", scope: "all", scope_value: null },
      { who: "lists", scope: "list-type", scope_value: "CIVIL_DAILY_CAUSE_LIST" },
      { who: "ticket", scope: "all", scope_value: null }
    ]);
    expect(
      await query(
        FIXED,
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_name IN ('visual_regression_verification', 'visual_regression_run')
            AND column_name IN ('setup_version', 'secrets', 'sign_in_origins', 'vault_secrets')`
      )
    ).toEqual([]);
    expect(
      await query(FIXED, `SELECT table_name FROM information_schema.tables WHERE table_name IN ('visual_regression_setup', 'visual_regression_drafting')`)
    ).toEqual([]);
    await expect(query(FIXED, `UPDATE "visual_regression_verification" SET scope = 'ticket', scope_value = '1' WHERE name = 'lists'`)).rejects.toThrow(
      /visual_regression_verification_scope_check/
    );
    await expect(query(FIXED, `UPDATE "visual_regression_run" SET scope = 'journey', scope_value = 'x'`)).rejects.toThrow(/visual_regression_run_scope_check/);
  });

  it("should keep a seed as a leftover once its run is deleted, and refuse a service a run does not seed or a token too long", async () => {
    await query(
      FIXED,
      `INSERT INTO "visual_regression_seed" (service, token, run_id) SELECT 'pip', 'uib1a2b3c', r.id FROM "visual_regression_run" r
         JOIN "visual_regression_verification" v ON v.id = r.verification_id WHERE v.name = 'lists'`
    );

    await query(FIXED, `DELETE FROM "visual_regression_run"`);

    expect(await query(FIXED, `SELECT service, token, run_id, removed_at FROM "visual_regression_seed"`)).toEqual([
      { service: "pip", token: "uib1a2b3c", run_id: null, removed_at: null }
    ]);
    await expect(query(FIXED, `INSERT INTO "visual_regression_seed" (service, token) VALUES ('ccd', 'uib000000')`)).rejects.toThrow(
      /visual_regression_seed_service_check/
    );
    await expect(query(FIXED, `INSERT INTO "visual_regression_seed" (service, token) VALUES ('cath', '${"u".repeat(41)}')`)).rejects.toThrow(
      /visual_regression_seed_token_check/
    );
  });
});

describe("the scratch database sweep's pattern", () => {
  const pattern = new RegExp(SCRATCH_PATTERN);

  it.each(["migrate", "migrate_bedrock", "migrate_bedrock_gone", "migrate_product", "migrate_titles", "assistant2", "x", "a_much_longer_suffix_9"])(
    "should match the name the generator produces for the %s suffix",
    (suffix) => {
      expect(scratchDatabase(suffix)).toMatch(pattern);
    }
  );

  it.each(["agent_hub", "agent_hub_test", "agent_hub_migrate_probe", "agent_hub_scratch_probe", `${SCRATCH_PREFIX}_migrate`])(
    "should leave %s alone, because nothing generated it",
    (name) => {
      expect(name).not.toMatch(pattern);
    }
  );
});

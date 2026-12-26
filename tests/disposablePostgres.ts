import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Client } = pg;
export const TEST_DB_URL = (process.env.TEST_DATABASE_URL ?? '').trim();
const PROD_DB_URL = (process.env.DATABASE_URL ?? '').trim();

function validateTestDatabaseUrl(urlStr: string): { ok: true } | { ok: false; reason: string } {
  if (!urlStr) {
    return {
      ok: false,
      reason: 'NOT EXECUTED: TEST_DATABASE_URL is not set (refusing to fall back to DATABASE_URL).',
    };
  }
  if (PROD_DB_URL && urlStr === PROD_DB_URL) {
    return {
      ok: false,
      reason: 'REFUSED: TEST_DATABASE_URL matches DATABASE_URL. Provide a separate disposable database.',
    };
  }
  try {
    const parsed = new URL(urlStr);
    const target = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    if (target !== '127.0.0.1/project1_disposable_test' || parsed.port !== '5433' || parsed.protocol !== 'postgresql:' || parsed.search || parsed.hash || parsed.username !== 'project1_test') {
      return {
        ok: false,
        reason: `REFUSED: TEST_DATABASE_URL appears to point to a production database (${parsed.hostname}${parsed.pathname}).`,
      };
    }
  } catch {
    return {
      ok: false,
      reason: 'REFUSED: TEST_DATABASE_URL is not a valid PostgreSQL connection URI.',
    };
  }
  return { ok: true };
}

const DB_CHECK = validateTestDatabaseUrl(TEST_DB_URL);
export const SKIP_REASON = DB_CHECK.ok ? false : DB_CHECK.reason;

function quoteIdent(ident: string): string {
  if (!/^[a-z0-9_]+$/.test(ident)) {
    throw new Error(`Unsafe schema identifier: ${ident}`);
  }
  return `"${ident}"`;
}

export async function openClient(schema?: string): Promise<pg.Client> {
  const client = new Client({ connectionString: TEST_DB_URL });
  await client.connect();
  if (schema) {
    await client.query(`SET search_path TO ${quoteIdent(schema)}`);
  }
  return client;
}

async function createPrerequisiteTables(client: pg.Client): Promise<{ userId: number; workspaceId: number }> {
  await client.query(`
    CREATE TABLE "users" (
      "id" serial PRIMARY KEY NOT NULL,
      "email" text NOT NULL UNIQUE
    );
    CREATE TABLE "workspaces" (
      "id" serial PRIMARY KEY NOT NULL,
      "name" text NOT NULL
    );
    CREATE TABLE "managed_ai_monthly_usage" (
      "id" serial PRIMARY KEY NOT NULL,
      "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
      "period_key" text NOT NULL,
      "refinements_used" integer DEFAULT 0 NOT NULL,
      "refinements_reserved" integer DEFAULT 0 NOT NULL,
      "input_tokens_total" integer DEFAULT 0 NOT NULL,
      "output_tokens_total" integer DEFAULT 0 NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE UNIQUE INDEX "managed_ai_monthly_usage_user_period_idx"
      ON "managed_ai_monthly_usage" USING btree ("user_id", "period_key");
    CREATE TABLE "managed_ai_daily_usage" (
      "id" serial PRIMARY KEY NOT NULL,
      "day_key" text NOT NULL UNIQUE,
      "provider" text DEFAULT 'groq' NOT NULL,
      "model" text DEFAULT '' NOT NULL,
      "requests_used" integer DEFAULT 0 NOT NULL,
      "requests_reserved" integer DEFAULT 0 NOT NULL,
      "input_tokens_total" integer DEFAULT 0 NOT NULL,
      "output_tokens_total" integer DEFAULT 0 NOT NULL,
      "rate_limit_hits" integer DEFAULT 0 NOT NULL,
      "provider_limit_requests" integer,
      "provider_remaining_requests" integer,
      "provider_limit_tokens" integer,
      "provider_remaining_tokens" integer,
      "provider_reset_requests" text DEFAULT '' NOT NULL,
      "provider_reset_tokens" text DEFAULT '' NOT NULL,
      "rate_limited_until" timestamp,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
  `);
  const u = await client.query(`INSERT INTO "users" ("email") VALUES ('stage2a7h-test@example.invalid') RETURNING "id"`);
  const w = await client.query(`INSERT INTO "workspaces" ("name") VALUES ('Project 1') RETURNING "id"`);
  return { userId: Number(u.rows[0].id), workspaceId: Number(w.rows[0].id) };
}

function loadMigration(name: string): string {
  return fs.readFileSync(path.resolve('drizzle', name), 'utf8');
}

export async function runWithIsolatedSchemas<T>(
  fn: (ctx: {
    upgradeSchema: string;
    freshSchema: string;
    upgradeClient: pg.Client;
    freshClient: pg.Client;
    userId: number;
    workspaceId: number;
  }) => Promise<T>
): Promise<T> {
  const suffix = crypto.randomBytes(6).toString('hex');
  const upgradeSchema = `stage2a7h_upg_${suffix}`;
  const freshSchema = `stage2a7h_fresh_${suffix}`;

  const admin = await openClient();
  let upgradeClient: pg.Client | null = null;
  let freshClient: pg.Client | null = null;

  try {
    await admin.query(`CREATE SCHEMA ${quoteIdent(upgradeSchema)}`);
    await admin.query(`CREATE SCHEMA ${quoteIdent(freshSchema)}`);

    upgradeClient = await openClient(upgradeSchema);
    freshClient = await openClient(freshSchema);

    const { userId, workspaceId } = await createPrerequisiteTables(upgradeClient);
    await createPrerequisiteTables(freshClient);

    // Seed historical rows BEFORE migrations to prove preservation (Scenario 2)
    await upgradeClient.query(
      `INSERT INTO managed_ai_monthly_usage (user_id, period_key, refinements_used, refinements_reserved, input_tokens_total, output_tokens_total)
       VALUES ($1, '2026-11', 7, 0, 1400, 900)`,
      [userId]
    );
    await upgradeClient.query(
      `INSERT INTO managed_ai_daily_usage (day_key, requests_used, requests_reserved, input_tokens_total, output_tokens_total)
       VALUES ('2026-11-15', 7, 0, 1400, 900)`
    );

    // 1. Sequential upgrade path: 0001 -> 0002 -> 0003 (and re-run 0003 for idempotency)
    await upgradeClient.query(loadMigration('0001_stage2a7c_durable_accounting.sql'));
    await upgradeClient.query(loadMigration('0002_stage2a7d_production_accounting.sql'));
    await upgradeClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));
    await upgradeClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));

    // 2. Fresh path: 0002 -> 0003
    await freshClient.query(loadMigration('0002_stage2a7d_production_accounting.sql'));
    await freshClient.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));

    return await fn({
      upgradeSchema,
      freshSchema,
      upgradeClient,
      freshClient,
      userId,
      workspaceId,
    });
  } finally {
    await upgradeClient?.end().catch(() => {});
    await freshClient?.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdent(upgradeSchema)} CASCADE`).catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdent(freshSchema)} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

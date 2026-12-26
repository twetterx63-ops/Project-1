// Stage 2A.7K: Full Drizzle-compatible isolated schema fixture for authenticated HTTP & restart tests.
// Does NOT modify tests/disposablePostgres.ts or any Stage 2A.7J file.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { openClient } from '../disposablePostgres.ts';

function quoteIdent(ident: string): string {
  if (!/^[a-z0-9_]+$/.test(ident)) {
    throw new Error(`Unsafe schema identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function loadMigration(name: string): string {
  return fs.readFileSync(path.resolve('drizzle', name), 'utf8');
}

export async function createFullAppPrerequisiteTables(client: pg.Client): Promise<void> {
  await client.query(`
    CREATE TABLE "users" (
      "id" serial PRIMARY KEY NOT NULL,
      "uid" text NOT NULL UNIQUE,
      "email" text NOT NULL,
      "display_name" text DEFAULT '' NOT NULL,
      "ai_consent_default" boolean DEFAULT false NOT NULL,
      "store_prompt_content" boolean DEFAULT false NOT NULL,
      "prompt_retention_days" integer DEFAULT 30 NOT NULL,
      "onboarding_complete" boolean DEFAULT false NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "workspaces" (
      "id" serial PRIMARY KEY NOT NULL,
      "owner_user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
      "name" text NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "subscriptions" (
      "id" serial PRIMARY KEY NOT NULL,
      "workspace_id" integer NOT NULL UNIQUE REFERENCES "workspaces"("id") ON DELETE cascade,
      "plan_tier" text DEFAULT 'starter' NOT NULL,
      "billing_cycle" text DEFAULT 'monthly' NOT NULL,
      "status" text DEFAULT 'mvp_preview' NOT NULL,
      "monthly_assessment_limit" integer DEFAULT 50 NOT NULL,
      "monthly_usage_record_limit" integer DEFAULT 250 NOT NULL,
      "max_projects" integer DEFAULT 3 NOT NULL,
      "assessments_used" integer DEFAULT 0 NOT NULL,
      "usage_records_used" integer DEFAULT 0 NOT NULL,
      "period_start" text NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "projects" (
      "id" serial PRIMARY KEY NOT NULL,
      "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
      "name" text NOT NULL,
      "description" text DEFAULT '' NOT NULL,
      "owner_label" text DEFAULT 'Owner' NOT NULL,
      "primary_provider" text DEFAULT 'openai' NOT NULL,
      "monthly_budget_inr" double precision DEFAULT 5000 NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "policy_library" (
      "id" serial PRIMARY KEY NOT NULL,
      "slug" text NOT NULL UNIQUE,
      "provider" text NOT NULL,
      "title" text NOT NULL,
      "category" text NOT NULL,
      "official_source_url" text NOT NULL,
      "factual_summary" text NOT NULL,
      "last_verified_date" text NOT NULL,
      "version_or_date" text NOT NULL,
      "verification_status" text NOT NULL,
      "applicable_region" text DEFAULT 'Global' NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "model_pricing" (
      "id" serial PRIMARY KEY NOT NULL,
      "slug" text NOT NULL UNIQUE,
      "provider" text NOT NULL,
      "model" text NOT NULL,
      "input_price_per_million_usd" double precision NOT NULL,
      "output_price_per_million_usd" double precision NOT NULL,
      "usd_to_inr_rate" double precision DEFAULT 84 NOT NULL,
      "effective_date" text NOT NULL,
      "source_url" text NOT NULL,
      "last_verification_date" text NOT NULL,
      "verification_note" text DEFAULT 'Illustrative reference — verify on official pricing page' NOT NULL
    );
    CREATE TABLE "budgets" (
      "id" serial PRIMARY KEY NOT NULL,
      "workspace_id" integer NOT NULL UNIQUE REFERENCES "workspaces"("id") ON DELETE cascade,
      "monthly_cap_inr" double precision DEFAULT 18000 NOT NULL,
      "threshold_50_enabled" boolean DEFAULT true NOT NULL,
      "threshold_75_enabled" boolean DEFAULT true NOT NULL,
      "threshold_90_enabled" boolean DEFAULT true NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "governance_rules" (
      "id" serial PRIMARY KEY NOT NULL,
      "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
      "project_id" integer REFERENCES "projects"("id") ON DELETE set null,
      "name" text NOT NULL,
      "description" text NOT NULL,
      "action_type" text NOT NULL,
      "default_decision" text DEFAULT 'Review' NOT NULL,
      "enabled" boolean DEFAULT true NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "policy_assessments" (
      "id" serial PRIMARY KEY NOT NULL,
      "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
      "created_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "activity_logs" (
      "id" serial PRIMARY KEY NOT NULL,
      "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
      "user_id" integer REFERENCES "users"("id") ON DELETE set null,
      "actor_label" text NOT NULL,
      "project_label" text DEFAULT '' NOT NULL,
      "provider" text DEFAULT 'system' NOT NULL,
      "activity_type" text NOT NULL,
      "severity" text DEFAULT 'Low' NOT NULL,
      "summary" text NOT NULL,
      "decision" text DEFAULT 'Allowed' NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE TABLE "prompt_studio_history" (
      "id" serial PRIMARY KEY NOT NULL,
      "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
      "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
      "idempotency_key" text,
      "refinement_mode" text DEFAULT 'byok' NOT NULL,
      "billing_source" text DEFAULT 'user_byok' NOT NULL,
      "target_mode" text DEFAULT 'verified_model' NOT NULL,
      "refinement_provider" text NOT NULL,
      "refinement_model" text NOT NULL,
      "target_provider" text NOT NULL,
      "target_model" text NOT NULL,
      "action_type" text NOT NULL,
      "style" text NOT NULL,
      "original_prompt" text DEFAULT '' NOT NULL,
      "improved_prompt" text DEFAULT '' NOT NULL,
      "prompt_stored" boolean DEFAULT false NOT NULL,
      "prompt_preview" text DEFAULT '' NOT NULL,
      "explanation" text DEFAULT '' NOT NULL,
      "key_changes_json" text DEFAULT '[]' NOT NULL,
      "targeted_aspects_json" text DEFAULT '[]' NOT NULL,
      "input_tokens" integer,
      "output_tokens" integer,
      "estimated_cost_inr" double precision,
      "ai_consent_used" boolean DEFAULT false NOT NULL,
      "linked_assessment_id" integer REFERENCES "policy_assessments"("id") ON DELETE set null,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    );
    CREATE UNIQUE INDEX "prompt_studio_history_ws_user_idem_idx"
      ON "prompt_studio_history" USING btree ("workspace_id", "user_id", "idempotency_key");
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
}

export async function runWithFullAppSchema<T>(
  fn: (ctx: { schema: string; client: pg.Client }) => Promise<T>
): Promise<T> {
  const schema = `stage2a7k_app_${crypto.randomBytes(6).toString('hex')}`;
  const admin = await openClient();
  let client: pg.Client | null = null;
  try {
    await admin.query(`CREATE SCHEMA ${quoteIdent(schema)}`);
    client = await openClient(schema);
    await createFullAppPrerequisiteTables(client);
    await client.query(loadMigration('0001_stage2a7c_durable_accounting.sql'));
    await client.query(loadMigration('0002_stage2a7d_production_accounting.sql'));
    await client.query(loadMigration('0003_stage2a7f_constraints_and_holds.sql'));
    return await fn({ schema, client });
  } finally {
    await client?.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

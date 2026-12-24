# Project 1 — Internal Intelligence Knowledge Foundation (Stage 2A.1)

**Version:** `2a.1.0` · **Schema:** `1.0.0` · **Status:** `foundation_unwired`

This directory contains Project 1's version-controlled, developer-maintained **Internal Intelligence Knowledge Base**. It is shared between the web workspace, the backend refinement layer (in future Stage 2A.2+), and the future Chrome extension.

## What this is NOT
- Not a user-uploaded Knowledge Files library (user documents stay strictly account/project-scoped in the backend).
- Not model training, fine-tuning, a paid embedding pipeline, or a vector database.
- Not wired into production prompt refinement yet (`localRefiner.ts`, `strategySelector.ts`, `server.ts`, and `HomePage.tsx` remain unchanged in Stage 2A.1).

## Structure
- `schemas.ts` — Pure TypeScript contracts (zero React, Node, Express, Firebase, DB, or third-party runtime dependencies).
- `validation.ts` — Zero-dependency runtime validator enforcing schema integrity, fact-verification tags, disabled numeric scoring, secret-leak checks, and non-empty coverage.
- `loader.ts` — Fail-safe, selective, versioned loader (`createValidatedKnowledgeLoader`, `defaultKnowledgeLoader`). Retrieves only the requested task/model/context/efficiency slice rather than dumping the entire knowledge base into a request.
- `core/principles.ts` — 9 core principles, 5 refinement depths (`A` No change → `E` Clarification needed), and multilingual preservation rules.
- `tasks/profiles.ts` — 13 domain-specific task profiles with English & Tamil identification cues and multi-task guidance.
- `models/profiles.ts` — 5 platform profiles (`generic`, `openai`, `anthropic`, `gemini`, `grok`). Strictly separates platform-level prompting guidance from unverified exact model-version specs (`status: "unknown"`).
- `context/rules.ts` — 5-way context classification (`required_missing`, `helpful_optional`, `already_provided`, `irrelevant`, `must_not_invent`), no-mandatory-placeholder policy, belief neutrality policy, and the `Who is Kanchi Mahaswamigal?` anti-expansion rule.
- `efficiency/rules.ts` — 8 efficiency rules distinguishing prompt size from task complexity, input vs output tokens, and estimates vs actual billing.
- `evaluation/criteria.ts` — 9 qualitative evaluation criteria (`numericScoringEnabled: false`).
- `policies/boundaries.ts` — Behavioral boundaries for the knowledge engine (references `src/shared/intelligence/policyRules.ts` instead of duplicating provider-risk detection rules).
- `examples/` — 66 curated reference prompt examples (English, Tamil, and mixed Tamil-English) marked `isModelEvaluationResult: false`.

## Baseline Notes for Stage 2A.2 (Not Changed Here)
During Stage 2A.1 baseline inspection, two existing Stage 1 heuristic behaviours were logged as Stage 2A.2 improvement targets:
1. `src/shared/intelligence/strategySelector.ts` (line 114): currently assigns `'detailed'` when `scriptInfo.codePointCount < 40`, which conflicts with the new refinement-depth rule that short clear prompts should not automatically become `'detailed'`.
2. `src/shared/intelligence/localRefiner.ts` (line 149): currently embeds generic `[specify if applicable]` placeholders inside the copyable prompt body instead of keeping optional suggestions separate from the ready-to-use prompt.

## Safety & Extension Compatibility
- Zero runtime dependencies imported inside `src/intelligence-knowledge/`.
- No credentials, API keys, or internal operational secrets allowed (enforced by `validation.ts`).
- Safe to bundle directly into a future browser extension without React, Firebase, or PostgreSQL.

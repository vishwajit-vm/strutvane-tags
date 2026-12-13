# NEXT: `feat/tags-0.1`

Branch: `feat/tags-0.1` (from `origin/main`, which held only README and LICENSE).

## Done
- Scaffold: synced files copied verbatim from strutvane-tooling `origin/main` `canonical/` (library profile), package.json, changeset, CLAUDE.md, RELEASE-READINESS.md.
- RFC.md: storage decision (one pure pivot per taggable model, not a morph table: the framework has no morph relations), Unicode name/slug rules, service, HTTP API, pivot generator, installer, framework gaps (§9), threat model (§11).
- Source: settings, slug rules, input checks, ORM bridge, `TagService` (find-or-create, attach/detach/sync through guards), policies, `withAnyTags`/`withAllTags`, JSON API under `/api/_tags`, `tags:pivot`, provider, installer.
- Tests on SQLite and PGlite (RLS as a non-owner role; composite tenant foreign keys), attack-style HTTP suites, fuzzed slug/input/query parsers, installer through the framework's installer kit, type-level tests.
- Security review (security-reviewer agent): 0 critical, 0 high, 4 medium, 5 low. The mediums and the fixable lows were fixed in d25f8c3, each with a regression test (`test/visibility.test.ts` and updated suites); the rest are documented residual risks (RFC §4, §6, §9).

## Results (agent-reported, not yet re-run by the coordinator)
- `npm run ci` 3x green at 6ea4c0a (155 tests each; statements 97.63, branches 95.93).
- After the fixes: see the final report (3x gate at d25f8c3).

## How to verify
- `npm ci` then `npm run ci` (3x green before any PR).

## Not done / follow-ups
- No MySQL / server-Postgres runs (no Docker used): the ORM and migrations are the framework's own.
- Add a `strutvane-tags` target to strutvane-tooling `manifest.json`.
- Port RFC.md to the hub.
- UI widgets (tag input, filter, cell, Tags page) after ui's field-widget registries (U4).
- Framework seams (RFC §9): morph relations, `whereDoesntHave` / package relations, includable internal tables, list filter registry, pivot events, model registry, `lockForUpdate`.
- Release order (HANDOFF 2026-12-09): merge the feature, then set `RELEASE_ENABLED`, then the version PR (never stage 0.0.0).

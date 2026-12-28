# NEXT: `feat/tags-0.1`

Branch: `feat/tags-0.1` (from `origin/main`, which held only README and LICENSE).

## Framework 0.5.8 update (2026-12-23, branch `feat/tags-0.1-fw058`)
- `@strutvane/framework` dev dependency 0.4.2 → **0.5.8** (npm `latest`); peer, `strutvane.framework` and `strutvane.compat` → `^0.5.0`. `^0.4.0` was dropped: only 0.5.8 is tested, and the 0.5 line is what apps get.
- `npm install`: only the framework entry changed in the lockfile; every entry resolves from registry.npmjs.org. `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities (dev-only moderates via the framework's drizzle-kit/hono remain).
- No type errors, test failures or deprecation warnings from the bump itself.
- No swap to a framework API: 0.5.x adds aggregates, `belongsToMany` relation descriptors in the manifest (RFC-0011) and a 422 `unique_combination` for duplicate links on pure pivots, but none closes an RFC §9 gap (`TenantRequiredError` is still two classes; `relationSingular`, `isInternalTable`, morph relations, `whereDoesntHave`, `lockForUpdate` still missing or internal). RFC §9 says so. The generated pivots keep their unique index, so the duplicate-link check changes nothing here.
- Suite timeout raised to 90 s (was 30 s), as in comments, for PGlite on a loaded machine.
- Test helpers pass `timeoutMs: 60_000` to the framework's `replayInSandbox` (default 10 s): on the loaded laptop 55 comments tests (same helper) failed with `replay_timeout` before the sandbox child even started. No product code changed for this.
- Synced files: identical to tooling `origin/main` `canonical/` (library profile, blob-compared). **No `strutvane-tags` target in tooling `manifest.json` yet** (tooling not edited).
- Changeset kept (text now says framework 0.5); `CHANGELOG.md` present. No `changeset version`, no `RELEASE_ENABLED`.
- Gate (agent-reported; the coordinator must re-run it): after `npm ci`, `npm run ci` 3x green in a row: 164 passed each (10 files), coverage statements 97.46, branches 95.55, functions 98.45, lines 98.36; build OK (runs took 223 s, 472 s and 391 s on the loaded laptop). `npm audit --omit=dev --audit-level=high`: 0.
- PR: held until the lead accepts the RFC draft (hub#49) and sets up the npm trusted publisher; then merge the feature, set `RELEASE_ENABLED`, then the version PR (never stage 0.0.0).

## Done
- Scaffold: synced files copied verbatim from strutvane-tooling `origin/main` `canonical/` (library profile), package.json, changeset, CLAUDE.md, RELEASE-READINESS.md.
- RFC.md: storage decision (one pure pivot per taggable model, not a morph table: the framework has no morph relations), Unicode name/slug rules, service, HTTP API, pivot generator, installer, framework gaps (§9), threat model (§11).
- Source: settings, slug rules, input checks, ORM bridge, `TagService` (find-or-create, attach/detach/sync through guards), policies, `withAnyTags`/`withAllTags`, JSON API under `/api/_tags`, `tags:pivot`, provider, installer.
- Tests on SQLite and PGlite (RLS as a non-owner role; composite tenant foreign keys), attack-style HTTP suites, fuzzed slug/input/query parsers, installer through the framework's installer kit, type-level tests.
- Security review (security-reviewer agent): 0 critical, 0 high, 4 medium, 5 low. The mediums and the fixable lows were fixed in d25f8c3 and 96e9dab, each with a regression test (`test/visibility.test.ts` and updated suites); the rest are documented residual risks (RFC §4, §6, §9).

## Results (agent-reported, not yet re-run by the coordinator)
- `npm run ci` 3x green at 6ea4c0a (155 tests each; statements 97.63, branches 95.93).
- After the review fixes: `npm run ci` 3x green at 96e9dab (164 tests each; statements 97.46, branches 95.55, functions 98.45, lines 98.36); check-code-rules, check-deps and check-package pass.
- A re-review of the fixes found nothing at medium or above; its one new low (the scan-budget cursor) is fixed in 96e9dab.

## How to verify
- `npm ci` then `npm run ci` (3x green before any PR).

## Not done / follow-ups
- No MySQL / server-Postgres runs (no Docker used): the ORM and migrations are the framework's own.
- Add a `strutvane-tags` target to strutvane-tooling `manifest.json`.
- Port RFC.md to the hub.
- UI widgets (tag input, filter, cell, Tags page) after ui's field-widget registries (U4).
- Framework seams (RFC §9): morph relations, `whereDoesntHave` / package relations, includable internal tables, list filter registry, pivot events, model registry, `lockForUpdate`.
- Release order (HANDOFF 2026-12-09): merge the feature, then set `RELEASE_ENABLED`, then the version PR (never stage 0.0.0).

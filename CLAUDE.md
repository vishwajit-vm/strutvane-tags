# CLAUDE.md: Strutvane Tags (`@strutvane/tags`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Tenant-scoped, typed tags on any model for Strutvane apps (spatie/laravel-tags): one `tags` table (name, slug, optional type, order), one pure pivot per taggable model (`post_tag`), attach/detach/sync from app code, `withAnyTags` / `withAllTags` query helpers, and a policy-checked JSON API under `/api/_tags`. An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.5.0`; dev pinned to 0.5.8) through its public subpaths, never on another add-on. Design: `RFC.md` (to be ported to the hub).

## Status

- 0.1 in development on `feat/tags-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main` (see NEXT.md).

## Code map

| Path | What |
|---|---|
| `src/settings.ts` | `config/tags.ts` validation (unknown keys refused) |
| `src/names.ts` | Name patterns, pivot naming (the framework's `belongsToMany` default) |
| `src/slug.ts` | Name and slug normalisation, script rules (RFC §4) |
| `src/input.ts` | Checks for new tags, changes and tag references (every issue at once) |
| `src/orm.ts` | The one cast to the ORM: `Tag`, generic tables, taggable classes with `tags()` |
| `src/service.ts` | `TagService`: tags, find-or-create, attach/detach/sync through guards |
| `src/policy.ts` | Policy checks and the per-request guard |
| `src/query.ts` | `withAnyTags` / `withAllTags` (`whereHas` on the app's relation) |
| `src/http/*` | Strict query parsers, handlers, RFC 9457 responses |
| `src/commands.ts` | `tags:pivot` |
| `src/cli.ts` | the `strutvane.commands` module: the same command, booting the app, so `node strut` finds it (A-14) |
| `src/provider.ts`, `src/installer.ts`, `src/install/stubs.ts` | Wiring and `node strut install:tags` |
| `src/install/tenancy.ts` | Reads `config/tenancy.ts` (quoted keys or not) and refuses a migration that disagrees (A-15/A-16; moves to framework#151) |

## Gotchas

- Storage is one pure pivot per taggable model, not a morph table: the framework has no morph relations (RFC §3, §9 gap 1).
- `type` is `''` for untyped tags in the database (NULLs are never unique); the API shows `null`.
- The ORM refuses `whereRaw` over tenant tables: query helpers go through `whereHas` on the app's own relation.
- Creates and links run in their own savepoints so a unique violation never aborts an outer PostgreSQL transaction.
- A hidden tag (policy `view` false) is reported exactly like a missing one, and sync/detach never touch it; the list filters before paging (keyset cursor), never after.
- Slugs are always derived from names; a `slug` key is refused.
- The ORM relation the service builds is `tagLinks()` (never `tags()`, which an app model may declare itself); `register(Post)` extends the app class so its global scopes apply.

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process; migrations replay through the framework's real sandbox.

## Boundaries (non-negotiable)

- Connections used: container tokens (`PolicyRegistryToken`, `LoggerToken`, `ClockToken`; its own `TagServiceToken`), HTTP routes (`app.addRoutes`), a console command, the installer.

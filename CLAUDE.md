# CLAUDE.md: Strutvane Tags (`@strutvane/tags`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Tenant-scoped, typed tags on any model for Strutvane apps (spatie/laravel-tags): one `tags` table (name, slug, optional type, order), one pure pivot per taggable model (`post_tag`), attach/detach/sync from app code, `withAnyTags` / `withAllTags` / `withoutTags` query helpers, and a policy-checked JSON API under `/api/_tags`. An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.4.0`) through its public subpaths, never on another add-on. Design: `RFC.md` (to be ported to the hub).

## Status

- 0.1 in development on `feat/tags-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main` (see NEXT.md).

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process; migrations replay through the framework's real sandbox.

## Boundaries (non-negotiable)

- Connections used: container tokens (`PolicyRegistryToken`, `LoggerToken`, `ClockToken`; its own `TagServiceToken`), HTTP routes (`app.addRoutes`), a console command, the installer.

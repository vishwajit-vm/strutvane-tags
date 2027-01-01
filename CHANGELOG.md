# @strutvane/tags

## 0.1.4

### Patch Changes

- c1d2112: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.1.3

### Patch Changes

- 28fc2b6: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.1.2

### Patch Changes

- 29b6fe6: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.1.1

### Patch Changes

- d767258: `node strut tags:pivot <table>` no longer answers "Unknown command", so a table can be made taggable as the README says. The CLI only finds package commands through `strutvane.commands` in package.json, which was missing. The package now ships that module; the command boots the app it runs in and shuts it down afterwards. A test compares the commands with every one the README and the code name, so they can't drift apart again.
- 561d0c8: Correction to the 0.1.0 release notes: they listed `withoutTags` among the query helpers, but 0.1 ships only `withAnyTags` and `withAllTags`. `withoutTags` needs a framework seam (`whereDoesntHave`, RFC §9 gap 2) and is not in 0.1, as the README's "Not in 0.1" list says. The `400 tags_invalid_query` hint now names the real paging parameter, `cursor` (the `next_cursor` of the previous page), instead of `page`, which the API refuses.
- 63b10d2: `install:tags` now reads `config/tenancy.ts` as create-strutvane writes it for a teams app (`"enabled": true`, quoted keys), as well as plain keys, ignoring comments. Before, it said "Tenancy is off" and wrote a tags table without a tenant column. When the setting can't be read as a plain `true` or `false`, the install stops and asks for `--tenancy` or `--no-tenancy` instead of guessing. Running the install again (for example with `--tenancy`, as it advised) no longer keeps a migration that disagrees with the tenancy setting and reports "0 file(s) changed": it stops before changing anything and says how to fix it, including how to roll the migration back when it has already run.

## 0.1.0

### Minor Changes

- ab41841: First release of `@strutvane/tags`, tenant-scoped typed tags on any model for `@strutvane/framework` 0.5, in the spirit of spatie/laravel-tags. Tags have a name, a slug, an optional type (`topic`, `colour`) and an order, and live in one `tags` table. Each taggable model gets its own pure pivot (`post_tag`, written by `node strut tags:pivot posts`), so the framework's `belongsToMany`, foreign keys with cascade and composite tenant keys all apply. App code attaches, detaches and syncs tags (by id or by name, creating missing ones) and filters queries with `withAnyTags`, `withAllTags` and `withoutTags`. A JSON API under `/api/_tags` lists, creates, renames, reorders and deletes tags and reads or changes a record's tags, authorized through the app's policies (deny by default; changing a record's tags needs `update` on it) and tenant-scoped (row-level security on PostgreSQL). Slugs are always derived from names by one documented Unicode normalisation that folds width, case and accents and refuses mixed-script lookalikes. Apps can register their own model classes so record lookups keep their global scopes. `node strut install:tags` writes the config, the tag policy, the migration and the provider.

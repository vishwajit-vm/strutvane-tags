# @strutvane/tags

## 0.1.1

### Patch Changes

- 561d0c8: Correction to the 0.1.0 release notes: they listed `withoutTags` among the query helpers, but 0.1 ships only `withAnyTags` and `withAllTags`. `withoutTags` needs a framework seam (`whereDoesntHave`, RFC §9 gap 2) and is not in 0.1, as the README's "Not in 0.1" list says. The `400 tags_invalid_query` hint now names the real paging parameter, `cursor` (the `next_cursor` of the previous page), instead of `page`, which the API refuses.

## 0.1.0

### Minor Changes

- ab41841: First release of `@strutvane/tags`, tenant-scoped typed tags on any model for `@strutvane/framework` 0.5, in the spirit of spatie/laravel-tags. Tags have a name, a slug, an optional type (`topic`, `colour`) and an order, and live in one `tags` table. Each taggable model gets its own pure pivot (`post_tag`, written by `node strut tags:pivot posts`), so the framework's `belongsToMany`, foreign keys with cascade and composite tenant keys all apply. App code attaches, detaches and syncs tags (by id or by name, creating missing ones) and filters queries with `withAnyTags`, `withAllTags` and `withoutTags`. A JSON API under `/api/_tags` lists, creates, renames, reorders and deletes tags and reads or changes a record's tags, authorized through the app's policies (deny by default; changing a record's tags needs `update` on it) and tenant-scoped (row-level security on PostgreSQL). Slugs are always derived from names by one documented Unicode normalisation that folds width, case and accents and refuses mixed-script lookalikes. Apps can register their own model classes so record lookups keep their global scopes. `node strut install:tags` writes the config, the tag policy, the migration and the provider.

# RFC (draft): `@strutvane/tags` 0.1, tenant-scoped typed tags on any model

- **Status:** Draft, written with the 0.1 implementation (branch `feat/tags-0.1`). The coordinator ports it to the hub as the next free RFC number.
- **Created:** 2026-12-13 (revised the same day after the security review: slugs are always derived, the list pages over visible tags only, `create` sees the would-be tag, hidden names answer like missing ones, app model classes can be registered, framework tables are refused, §6 lists the residual risks)
- **Affects:** new add-on `@strutvane/tags` only. No framework change; the framework gaps it found are listed in §9.
- **Blueprint:** hub package checklist item 21 ("tenant-scoped typed tags on any model"), `docs/research/2026-11-14-package-catalogue-v2.md` §21 (and F5, F6, F12, U4), `docs/18-v2-blueprint.md`.
- **Related:** ADR-0007 (tenancy and RLS), ADR-0008 (policy semantics), RFC-0003 (problem codes), RFC-0009 (relations, pure pivots, `belongsToMany`), integration map §2–6.

## 1. Summary

spatie/laravel-tags for Strutvane: "tag this deal `priority: high` and `topic: renewals`, then show me every deal tagged `renewals`." Tags live in one table per app, belong to one team (tenant), have a name, a slug, an optional type and an order. Records are linked to tags through **one pure pivot table per taggable model** (`post_tag`), so the framework's own `belongsToMany`, real foreign keys and composite tenant keys do the linking.

```ts
// config/tags.ts (written by the installer)
models: { posts: {}, deals: { model: 'Deal' } }, types: ['topic', 'priority']
```

```text
node strut tags:pivot posts      # writes the post_tag migration, then: node strut migrate
```

```ts
import { tags, withAnyTags, withAllTags } from '@strutvane/tags'
await tags().attach(post, ['Release notes', 'Security'], { type: 'topic' })  // creates missing tags
await tags().sync(post, [3, 7])                                              // exactly these ids
const posts = await withAnyTags(Post.query(), ['security'], { type: 'topic' }).get()
```

```text
GET    /api/_tags?type=topic&q=sec        → the team's tags (Tag policy viewAny)
POST   /api/_tags                         → create (Tag create)
PATCH  /api/_tags/12                      → rename / reorder (Tag update)
PUT    /api/_tags/posts/42                → set a record's tags (update on the post)
```

Defaults that keep it safe: reads and writes are **denied by default** (no policy, no access), every query is **tenant-scoped** (the ORM's scope, PostgreSQL row-level security, and composite foreign keys that make a cross-team link impossible even in raw SQL), changing a record's tags needs **`update` on that record**, and every name goes through **one Unicode normalisation** that folds lookalikes or refuses them (§4).

## 2. Scope of 0.1

| In | How |
|---|---|
| tags with `name`, `slug`, optional `type`, `order`, per tenant | the `tags` table (§3), `{ internal: true }` |
| attach, detach, sync on the tables listed in `config/tags.ts` | per-model pure pivots and the ORM's `belongsToMany` (§3) |
| find-or-create by name, by type | `tags().findOrCreate()`, `attach`/`sync` with names |
| query helpers: records with any / all of the given tags | `withAnyTags`, `withAllTags` (`whereHas`, §5) |
| HTTP API: list, show, create, rename/reorder, delete tags; read and change a record's tags | `app.addRoutes` under `/api/_tags` in the `api` group (§6) |
| authorization | the app's policies through `PolicyRegistry`, deny by default (§6) |
| a pivot generator | `node strut tags:pivot <table>` (§3) |
| installer | `node strut install:tags` (§8) |

**Not in 0.1:** the UI (tag input, filter, cell and a Tags page: they need ui's field-widget registries, catalogue U4); `?include=tags` and `filter[tags]` on the generated CRUD API (framework gaps 3 and 4, §9); `withoutTags` (gap 2); translatable names (spatie's JSON names); changing a tag's type; merging tags; tag counts; domain events for link changes (gap 6); field-level read rules for tags.

## 3. Storage: one `tags` table, one pivot per taggable model (decided)

The catalogue sketched a polymorphic `taggables (tag_id, taggable_type, taggable_id)` table on top of morph relations (F6). The framework 0.4.2 has no morph relations (RFC-0009 ships `belongsTo`, `hasMany` and `belongsToMany` over **pure pivots**). Both shapes were weighed:

| | Polymorphic `taggables` | **Per-model pivot `post_tag` (chosen)** |
|---|---|---|
| Referential integrity | none: `taggable_id` can't be a foreign key (it points at many tables); a hard-deleted record leaves links behind unless a listener cleans up, and mass deletes emit no events | real foreign keys, `ON DELETE CASCADE` both ways: deleting a record or a tag removes its links, on every engine |
| Tenant integrity | only the ORM's scope and RLS on the link table | the schema builder makes both keys **composite `(tenant, key)`**, so the database itself refuses a link from one team's record to another team's tag, even from raw SQL or a forgotten scope (tested on SQLite and PGlite) |
| Framework support | none on 0.4.2: every query, attach and existence check hand-written, and `whereRaw` on a tenant table is refused by the ORM | `belongsToMany(Tag, 'post_tag')` as is: `attach`/`detach`/`sync` in one transaction with typed keys and a visibility check of every tag in the current tenant; `whereHas` for the query helpers |
| Key types | one `taggable_id` column must hold integers and UUIDs as text, so comparisons cast per engine | the pivot's key has the parent's own type (`foreignId` or `foreignUuid`) |
| Adding a model | a config line | a config line and one generated migration (`node strut tags:pivot posts`) |

The cost of the chosen shape is one migration per taggable model; the command writes it from the app's schema (the parent's key type, tenancy), the way `queue:table` writes the queue tables. When morph relations land (F6), a `taggables` mode can be added without changing the public API (§10).

**`tags`** (migration `create_tags_table`, written by the installer):

| Column | |
|---|---|
| `id` | `t.id()` |
| `tenant_id` | `t.tenant('<column>')` when the app has tenancy |
| `type` | string(64), `''` for an untyped tag. Not NULL: a unique index treats NULLs as distinct on every engine, so two untyped `news` tags could exist. The API shows `null`. |
| `name` | string(255); at most 100 code points after normalisation |
| `slug` | string(255); at most 150 code points |
| `sort_order` | integer, default 0 (`order` in the API) |
| `created_at`, `updated_at` | `t.timestamps()` |
| unique | `(tenant, type, slug)`: the tenant prefix is added by the schema builder |
| index | `(tenant, type, sort_order)` |

**`<singular>_tag`** (`node strut tags:pivot posts` → `post_tag`): `id`, the tenant column, `post_id` (`foreignId` or `foreignUuid`, `constrained('posts')`, cascade), `tag_id` (`constrained('tags')`, cascade), unique `(post_id, tag_id)`, index `(tag_id)`. The name is Laravel's (and the framework's `belongsToMany` default): the two singulars in alphabetical order, so `belongsToMany(Tag)` finds it without arguments. `config/tags.ts` may name another pivot (`models.posts.pivot`).

Both tables are `{ internal: true }`: the generated CRUD API never serves them, so the package is the only writer of tags and links and every name passes its normalisation. (The price: `?include=tags` is not available, gap 3.) A taggable table must have an `id` primary key (`t.id()` or `t.uuid('id').primary()`), which is what `belongsToMany` links to; a soft-deleting table keeps its links while trashed (restore brings them back), and loses them on `forceDelete()`. In a tenancy app a **global** table (`{ global: true }`) can be tagged too: its pivot is still per tenant, so each team tags shared rows with its own tags.

## 4. Names and slugs: one normalisation (decided)

A tag is found by its slug, unique per tenant and type, so two names a person reads as the same must give one slug, and names that only *look* alike must not pass as each other. `src/slug.ts`:

1. **NFKC**: full-width `ＰａｙＰａｌ` → `PayPal`, ligatures, superscripts.
2. **Lower case** (locale-independent), NFKC again; Greek final `ς` as `σ`.
3. **Invisible characters removed** (default-ignorable code points: zero-width spaces and joiners, soft hyphen, bidi controls, variation selectors).
4. **Accents folded on Latin letters and digits only** (`Crème` → `creme`). Marks on other scripts are part of the letter (`й` ≠ `и`; Devanagari vowel signs), so they stay; a mark with no letter before it is dropped.
5. **Separators**: every run of non-letters/digits (punctuation, symbols, emoji) becomes one `-`, trimmed at both ends.
6. **One script** (UTS #39 "highly restrictive"): the slug's letters come from a single script, or Latin + Han + Hiragana + Katakana, Latin + Han + Bopomofo, Latin + Han + Hangul. `pаypal` with a Cyrillic `а` is **refused** (`mixed_scripts`), not stored next to `paypal`. `scripts` in `config/tags.ts` can allow only some scripts (`['Latin']`).

Why not ASCII-only, like the framework's `slugify` (which also turns `Работа` into `item`)? Tags are user vocabulary in every language; an ASCII slug would collapse every non-Latin tag into one. **Residual risk, documented:** a name written entirely in another script that resembles a Latin word (`аре`, all Cyrillic) is a different, valid tag. It lives in the creator's own tenant and grants nothing; apps that want Latin only say `scripts: ['Latin']`.

**Names** are stored as typed but normalised: NFC, trimmed, inner whitespace collapsed, 1–100 code points, and **refused** if they contain control, format (except ZWNJ/ZWJ, which Indic, Persian and emoji text needs), private-use, unassigned or lone-surrogate code points: names are shown to other people, and bidi controls reorder what they read (Trojan Source). A name whose slug would be empty (`👩‍💻`) is refused (`no_letters`).

**Slugs are never sent, always derived** from the name (on create, and again on every rename). A client-chosen slug would let a tag *named* "Approved" carry the slug `rejected`, so attaching by the name "Rejected" would link the tag everyone reads as "Approved", and it would skip every rule above for the name. A `slug` key in a body is `unknown_key`.

**Also residual:** same-script lookalikes are not folded (`pɑypɑl` with a Latin alpha, `paıd` with a dotless ı, `payłal`). Folding them needs a UTS #39 skeleton table; a skeleton check against existing slugs of the type is a follow-up (§10). Like whole-script lookalikes, they stay inside the creator's tenant and grant nothing.

**Collisions** are never resolved by numbering (unlike the framework's `-2` slugs): the same slug in the same type *is* the same tag. Creating it again is `409 tags_duplicate`; attaching by name reuses it; two requests racing to create it settle on the unique index (the loser re-reads the winner's tag).

## 5. App code: the service and the query helpers

`tags()` returns the app's `TagService` (bound at boot; `tags_not_installed` without the provider). App code is trusted like the ORM: the service **does not check policies** (the HTTP layer does), but it always runs in the caller's tenant scope.

| Method | |
|---|---|
| `create({ name, type?, order? })` | normalised, slug derived, `tags_duplicate` on a taken slug |
| `find(refs, { type? })`, `findOrCreate(names, { type? })` | by id, or by name/slug within a type |
| `update(id, { name?, order? })`, `delete(id)` | a rename re-derives the slug; delete cascades to every link |
| `list({ type?, search?, cursor?, limit? })` | ordered by `sort_order`, then `id`; keyset cursor |
| `register(Post)` | use the app's own model class for a table (its global scopes and connection), in a provider's `boot()` |
| `of(record, { type? })` | a record's tags |
| `attach(record, refs, { type? })` | ids or names (missing names are created); idempotent |
| `detach(record, refs?, { type? })` | without refs: all (of the type) |
| `sync(record, refs, { type? })` | exactly these (within the type when given) |

`record` is a model instance of a configured table (its class's `table`) or `{ table, id }`; it is loaded in the current tenant first (`tags_not_found` otherwise). Refs are tag ids (numbers) or names (strings); at most 50 per call, and a record carries at most `maxTagsPerRecord` (default 50) tags.

**Query helpers** are synchronous and use the ORM's `whereHas` on the model's own relation:

```ts
// app/models/post.ts: one line, which also gives post.tags() in app code
tags() { return this.belongsToMany(Tag, 'post_tag') }   // Tag: export class Tag extends Model('tags') {}

withAnyTags(Post.query(), ['security', 'release-notes'], { type: 'topic' })  // EXISTS … slug IN (…)
withAllTags(Post.query(), ['security', 'release-notes'])                      // one EXISTS per tag
```

Strings are normalised with the §4 rules (a name and its slug match the same tag); numbers are ids; a list may not mix them. The relation is the app's (default name `tags`, `{ relation }` to change it): the ORM refuses raw SQL over tenant tables (good) and has no way to attach a relation to an app's class from outside (gap 2). Because the subquery runs through `whereHas`, the tag table's tenant scope and the pivot's tenant condition apply.

## 6. HTTP API: authorization and tenancy (deny by default)

Routes are added with `app.addRoutes(…, { prefix: '/api/_tags', group: 'api' })`: the app's API middleware (CSRF on unsafe methods, rate limiting). The path's last segment starts with `_` (catalogue F12), so it never meets a resource route; `path` in the config moves it.

| Route | Needs |
|---|---|
| `GET /api/_tags?type=&q=&cursor=&limit=` | signed in (401); `viewAny` on `Tag` (403); each listed tag also passes `view` |
| `POST /api/_tags` `{ name, type?, order? }` | `create` on `Tag` for the would-be tag `{ type, name, slug }` (403) |
| `GET /api/_tags/{tag}` | `view` on that tag, else the same 404 as a missing one |
| `PATCH /api/_tags/{tag}` `{ name?, order? }` | `view` (404) and `update` (403) on that tag |
| `DELETE /api/_tags/{tag}` | `view` (404) and `delete` (403); removes it from every record |
| `GET /api/_tags/{table}/{id}?type=` | `view` on the record under its model's policy, else 404; tags the reader may not `view` are left out |
| `PUT /api/_tags/{table}/{id}` `{ tags, type? }` | record `view` (404) and **`update`** (403); every existing tag `view` (else `unknown_tag`, the same as a missing tag); a new name `create` on `Tag` (403) |
| `POST /api/_tags/{table}/{id}/attach`, `/detach` `{ tags, type? }` | as `PUT` (detach never creates) |

- **Policies:** the tag target is `{ name: 'Tag' }` (`app/policies/tag.policy.ts`, written by the installer, denying everything until edited, or `registry.register({ name: 'Tag' }, policy)`); a record's model name is `models.<table>.model`, default the singular PascalCase of the table (`Post`). Only a literal `true` allows; a policy that throws denies.
- **Same 404, no enumeration:** an unlisted table, a malformed id, a missing record, a trashed record, another tenant's record and a record the caller may not `view` all answer `404 tags_not_found`; so do a missing tag, another tenant's tag and a tag the caller may not `view`. In a body, an unknown, foreign or invisible tag id is the same `422` issue `unknown_tag`.
- **The list pages over visible tags only.** The `view` check runs before paging: the list walks tags in `(order, id)` order, keeps those the reader may view, and its `next_cursor` (`<order>.<id>` of the last tag shown, `null` when no further visible tag exists) is computed from visible tags only, so a page, its size and its cursor are the same whether hidden tags exist or not. One request reads at most 1,000 rows (`MAX_SCAN`, which also bounds the `view` calls): past that, the page ends early and its cursor continues from the last tag it shows, never from a hidden row. So a run of more than 1,000 hidden tags in a row ends the list for that reader (narrow it with `type` or `q`); that a list ended early is the one thing a reader can notice, and it says nothing about which tags are hidden.
- **Hidden names answer like missing ones.** Attaching by a name whose tag the caller may not view takes the missing-name path: without `create` it is the same `403`; with `create`, a tag the caller could not view (new or existing) is the issue `unknown_tag` and nothing is kept. `POST` answers a slug held by a hidden tag like creating a tag the caller could not view (`403`).
- **`create` sees the would-be tag** (`{ type, name, slug }`), so an app can say who creates which type; a tag its creator could not view is refused and not kept.
- **Hidden tags are never touched:** `PUT` (sync) and `detach` only change links to tags the caller may `view`; links to other tags stay as they are. Otherwise a sync from someone who can't see a tag would silently remove it.
- **Mass assignment:** bodies are checked against an exact key list (an unknown key, including `__proto__`, `constructor`, `tenant_id`, `id`, `slug` on attach, is a 422 issue `unknown_key`); inserts are built from the validated fields only, the tenant comes from the request.
- **Tenancy:** both tables have the tenant column in tenancy apps: the ORM's scope applies to every read and write, PostgreSQL enables the ADR-0007 RLS policies (RESTRICTIVE, `FORCE`), and composite foreign keys refuse cross-tenant links. A request without a tenant gets `403 tags_tenant_required`.
- **Records are loaded through the app's model class once registered** (`app.make(TagServiceToken).register(Post)` in a provider's `boot()`), so its global scopes and connection apply. Without it, a plain model over the table is used (gap 8): the record policy's `view` and `update` must then enforce everything themselves, since a global scope of the app's class is not applied.
- **Framework and identity tables** (`users`, `sessions`, `teams`, `team_*`…) can't be listed under `models`: their packages own them, and in a tenancy app they are usually global.
- **Without a team** (tenancy on, no current tenant), every route answers `403 tags_tenant_required` before anything else, so taggable tables are not told apart.
- **Strict parsing:** unknown query parameters, repeated ones, `limit` outside 1–100, malformed cursors, types, ids and searches are `400 tags_invalid_query`; values reach SQL only as bound parameters through the ORM.
- **Bounds:** ≤ 50 refs per request, ≤ `maxTagsPerRecord` tags per record (`too_many_tags`; a soft limit under concurrent writes), names ≤ 100 code points, the framework's body limit.
- **Residual risks (documented, not fixed in 0.1):**
  - Whoever may `create` tags of a type learns which slugs of that type are taken, even by tags `view` hides from them (`409` on `POST` for a visible holder, an issue on attach): one slug namespace per type can't hide that. Keep `view` and `create` consistent per type; give hidden tags their own type.
  - A rename into a slug that a hidden tag holds answers `409` (it needs `update` on a visible tag).
  - The per-record cap counts every link, hidden ones included, so a user who can change a record can work out how many hidden tags it carries; and under concurrent writes the cap is soft (no row lock in the ORM).
- **Problems** are RFC 9457 with lowercase `snake_case` codes from one catalog (`src/errors.ts`); `422 tags_validation_failed` carries every issue (`path`, `field`, `code`, `message`); messages never echo input.

## 7. The pivot generator

`node strut tags:pivot <table> [--pivot=<name>]` (inside the app, so the schema snapshot is loaded):

- refuses a table that isn't in the schema (`node strut migrate` first), `tags` itself, a framework or identity table (`users`, `sessions`, queue tables, `team_*`…: their own packages own them; the config refuses them too), and a table without an `id` key of kind `id` or `uuid`;
- writes `database/migrations/<now>_create_<pivot>_table.ts` with the parent's key type and, in a tenancy app, the tenant column; it never overwrites, and does nothing when a `create_<pivot>_table` migration already exists (idempotent);
- prints the two lines to add: the table under `models` in `config/tags.ts`, and the relation for the query helpers.

## 8. Installer

`node strut install:tags [--tenancy | --no-tenancy]`:

1. writes `config/tags.ts` (never overwriting yours) and `app/policies/tag.policy.ts` (deny-all, with what each ability guards);
2. writes the migration `create_tags_table` (fixed name: installing twice never makes a second copy), with `t.tenant('<column>')` when `config/tenancy.ts` says `enabled: true` (or `--tenancy`); comments in that file are ignored;
3. lists `TagsServiceProvider` in `bootstrap/providers.ts` and `tags` in `config/index.ts` through the devkit's `AppPatcher`.

No `.env` keys: nothing here is environment-specific. Idempotent and order-independent. Uninstall removes the provider and the config-index entry, and keeps the files and the tables (dropping data is a migration's decision).

## 9. Framework gaps found (0.4.2; re-checked against 0.5.8: all still open)

0.5.x adds query aggregates, `belongsToMany` relation descriptors in the manifest (RFC-0011) and a 422 `unique_combination` for a duplicate link on a pure pivot, but none of these closes a gap below: `TenantRequiredError` is still two classes (package root and `/database`), and `relationSingular`, `isInternalTable`, morph relations, `whereDoesntHave` and `lockForUpdate` are still missing or internal. The tag pivots keep their unique index on both keys, so the new duplicate-link check changes nothing here.

| # | Gap | Effect on 0.1 | Proposed seam |
|---|---|---|---|
| 1 | No morph relations (`morphToMany`, catalogue F6) | one pivot per taggable model and a generator command instead of one `taggables` table | morph relations with a morph map and composite tenant keys |
| 2 | No way to add a relation to an app's model from a package (catalogue F5 behaviours), no `whereDoesntHave`, and `whereRaw` refuses tenant tables | the query helpers need the app to declare `tags()` on its model; no `withoutTags` | `Model.addRelation(name, factory)` or behaviours; `whereDoesntHave` |
| 3 | The relation allow-list drops relations to `{ internal: true }` tables | `?include=tags` is impossible without exposing `tags` to the generated CRUD API, which would bypass the slug rules | an "includable but not routed" table flag |
| 4 | No extension point for the generated list filters (catalogue U4/X4) | no `filter[tags][in]=` on `GET /api/posts` | a filter registry for resource lists |
| 5 | `relationSingular` (the `belongsToMany` default naming) is internal | copied in `src/names.ts` | export it from `/database` |
| 6 | `attach`/`detach`/`sync` emit no domain events | activity-log can't record tag changes | `<model>.pivotAttached/Detached` events after commit |
| 7 | The ORM's `slugify` is ASCII-only and numbers collisions | tags have their own Unicode slug rules (§4) | a shared, confusable-aware `slugify` in `/core` |
| 8 | No table → model class registry | unless the app registers its class (`register(Post)`), the record is loaded through a generic class over its table: the class's global scopes and `connection` don't apply, and a policy calling its methods fails closed (404) | a model registry by table (shared with activity-log gap 6) |
| 9 | Two `TenantRequiredError` classes (package root vs ORM) | matched by name and code | export the ORM's from `/database` (activity-log gap 8) |
| 10 | `isInternalTable` is not exported | the framework's list is copied (`src/names.ts`) | export it from `/schema` |
| 11 | No row lock (`lockForUpdate`) in the query builder | the per-record cap is soft under concurrency | `Builder.lockForUpdate()` |

## 10. Later

UI widgets (U4); a UTS #39 skeleton check so a new slug can't look like an existing one of its type; a `taggables` mode once morph relations exist (the service and API keep their shape: only the storage changes); translatable names; tag merging; per-type policies sugar; counts per tag; domain events once gap 6 is closed.

## 11. Threat model

| Threat | Mitigation | Tested by |
|---|---|---|
| **Cross-tenant tag read** (list, show, a record's tags) | tenant column + ORM scope on every query; RLS on PostgreSQL; a foreign tag is the same 404 as a missing one | `test/http.test.ts` (tenancy), `test/rls.test.ts` (PGlite, non-owner role) |
| **Cross-tenant attach** (tenant A links its record to B's tag id, or B's record) | the record and every tag are loaded in the caller's tenant (404 / `unknown_tag`); the ORM's attach re-checks visibility in the transaction; composite `(tenant, key)` foreign keys refuse the row in the database even from raw SQL | `test/http.test.ts`, `test/service.test.ts`, `test/rls.test.ts` |
| **Tagging a record the actor can't change** | record `view` (else 404) and `update` (else 403) under the record's own policy; deny without a policy | `test/http.test.ts` ("record tags") |
| **Seeing or removing tags the actor may not see** | per-tag `view` on reads; sync/detach only touch visible tags | `test/http.test.ts` |
| **Slug injection / collisions** (SQL in names, `../`, `Release-Notes` vs `release-notes`, two spellings of one slug) | bound parameters only; slugs are always derived from the name, never sent; the unique `(tenant, type, slug)` index; races settle on it | `test/slug.test.ts` (fuzzed), `test/service.test.ts`, `test/http.test.ts` |
| **Unicode confusables** (`pаypal`, full-width, zero-width, bidi controls, combining-mark stacks) | §4: NFKC, case and Latin-accent folding, invisible characters removed or refused, one script per slug | `test/slug.test.ts`, `test/http.test.ts` |
| **Mass assignment** (`tenant_id`, `id`, extra keys) | exact key lists per body; inserts from validated fields only | `test/http.test.ts` ("attack-style") |
| **Prototype pollution** (`__proto__`, `constructor` keys) | the framework's safe JSON parser; unknown keys refused before any use; outputs built fresh | `test/http.test.ts`, `test/units.test.ts` (fuzzed) |
| **Oversized input** (huge names, thousands of refs, deep JSON) | names ≤ 100 code points, slugs ≤ 150, ≤ 50 refs, ≤ `maxTagsPerRecord`, the framework's body limit | `test/http.test.ts` |
| **Enumeration** (which tables are taggable, which ids exist) | same 404 for unlisted table, missing, foreign and hidden; same `unknown_tag` issue | `test/http.test.ts` |
| **Policy errors** | a policy that throws denies; a non-`true` answer denies | `test/units.test.ts` ("policy checks") |
| **Learning about hidden tags** (list pages and cursors, names on attach, creates in a hidden type) | §6: paging over visible tags, hidden names on the missing-name path, creates of invisible tags refused and rolled back | `test/visibility.test.ts` |
| **App rules outside the policy** (global scopes) | `register(Post)` | `test/visibility.test.ts` |
| **Framework tables tagged** | refused in the config and by `tags:pivot` | `test/visibility.test.ts`, `test/provider.test.ts` |
| **Second write path** (the generated CRUD API writing `tags` or a pivot with unnormalised slugs) | both tables `{ internal: true }`: never routed, never in the manifest | `test/installer.test.ts` |
| **Deleting a tag removes it from records the actor can't update** | by design: `delete` on `Tag` is a strong permission, documented in the policy stub | — |

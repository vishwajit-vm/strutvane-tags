# strutvane-tags

[![npm](https://img.shields.io/npm/v/@strutvane/tags)](https://www.npmjs.com/package/@strutvane/tags)

**npm:** [`@strutvane/tags`](https://www.npmjs.com/package/@strutvane/tags) · **Changelog:** [CHANGELOG.md](CHANGELOG.md) · **Docs:** [strutvane-docs.vercel.app](https://strutvane-docs.vercel.app/)

> **Status:** 0.1.0 is released on npm; changes are listed in the [CHANGELOG](CHANGELOG.md). Design: [`RFC.md`](RFC.md).

**Tags** for [Strutvane](https://github.com/vishwajit-vm/strutvane) apps, in the spirit of spatie/laravel-tags: typed tags on any record, kept per team (tenant), with a policy-checked JSON API.

| | |
|---|---|
| Package | `@strutvane/tags` |
| Needs | `@strutvane/framework` `^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0` (peer) |
| License | MIT © Vishwajit Mall |

## What you get

- One `tags` table: a tag has a **name**, a **slug**, an optional **type** (`topic`, `colour`, …) and an **order**, and belongs to one team in a tenancy app.
- One **pure pivot per taggable model** (`post_tag`), written by `node strut tags:pivot posts`: real foreign keys that cascade on delete, and, between tenant tables, composite `(tenant, key)` keys, so the database itself refuses a link across teams.
- App code: `tags().attach(post, ['Security'])`, `detach`, `sync`, `findOrCreate`, and the query helpers `withAnyTags` / `withAllTags`.
- A JSON API under `/api/_tags`: list, create, rename, reorder and delete tags; read and change a record's tags. Deny by default.
- One Unicode normalisation for names and slugs that folds lookalikes or refuses them.

## Install

```text
node strut install:tags          # config/tags.ts, app/policies/tag.policy.ts, the tags migration, the provider
node strut migrate
node strut tags:pivot posts      # database/migrations/<now>_create_post_tag_table.ts
node strut migrate
```

Then list the table in `config/tags.ts`:

```ts
export default defineConfig(() => ({
  models: { posts: {}, deals: { model: 'Opportunity' } }, // model: the policy name, default the singular (Post)
  types: ['topic', 'priority'],   // null allows any type name; untyped tags are always allowed
  scripts: null,                  // e.g. ['Latin'] to allow Latin slugs only
  maxTagsPerRecord: 50,
  path: '/api/_tags',
}))
```

`install:tags` detects tenancy from `config/tenancy.ts` (or `--tenancy` / `--no-tenancy`). It adds no `.env` keys. Installing twice changes nothing; uninstalling removes the provider and the config entry and keeps your files and data. A taggable table needs an `id` key (`t.id()` or `t.uuid('id').primary()`); `tags:pivot` reads its type from the schema.

## App code

```ts
import { tags, withAllTags, withAnyTags } from '@strutvane/tags'

await tags().attach(post, ['Security', 'Release notes'], { type: 'topic' }) // missing names are created
await tags().attach(post, [3, 7])                                         // or ids
await tags().detach(post, ['Security'], { type: 'topic' })
await tags().sync(post, ['Urgent'], { type: 'priority' })                 // only the priority tags change
const list = await tags().of(post)                                        // [{ id, type, name, slug, order }]

await tags().create({ name: 'Security', type: 'topic', order: 1 })
await tags().update(3, { name: 'Security advisories' })                   // the slug follows the name
await tags().list({ type: 'topic', search: 'sec', limit: 25 })          // { data, nextCursor }
await tags().delete(3)                                                    // removed from every record
```

A record is a model instance of a listed table, or `{ table, id }`. App code is trusted like the ORM (no policy checks), but always runs in the current tenant. Mistakes are `TagsError`s with a `code` and, for input, every issue at once.

**Register your model class** when it has global scopes or its own connection, so record lookups (app code and the API) go through it:

```ts
// app/providers/app.provider.ts, in boot(app)
app.make(TagServiceToken).register(Post)   // TagServiceToken from '@strutvane/tags'
```

Without it, a plain model over the table is used, and the record policy's `view` and `update` must enforce everything on their own. Framework and identity tables (`users`, `teams`, `team_*`, …) can't be made taggable.

### Query helpers

They use the ORM's `whereHas` on your model's relation, so add it once:

```ts
// app/models/tag.ts
export class Tag extends Model('tags') {}
// app/models/post.ts
tags() { return this.belongsToMany(Tag, 'post_tag') }
```

```ts
await withAnyTags(Post.query(), ['security', 'release-notes'], { type: 'topic' }).get()
await withAllTags(Post.query(), ['Security', 'Release Notes']).get()   // names and slugs match alike
await withAnyTags(Post.query(), [3, 7], { relation: 'labels' }).get()  // ids, another relation name
```

## HTTP API

Mounted in the `api` group (CSRF on unsafe methods, rate limiting). Every answer is `no-store`; problems are RFC 9457 with `tags_*` codes, and `422 tags_validation_failed` lists every issue.

| Route | Body | Needs |
|---|---|---|
| `GET /api/_tags?type=&q=&cursor=&limit=` | | `viewAny` on `Tag`; each tag also `view` |
| `POST /api/_tags` | `{ name, type?, order? }` | `create` on `Tag` (it sees `{ type, name, slug }`) |
| `GET /api/_tags/{tag}` | | `view` on the tag |
| `PATCH /api/_tags/{tag}` | `{ name?, order? }` | `view` + `update` on the tag |
| `DELETE /api/_tags/{tag}` | | `view` + `delete` on the tag |
| `GET /api/_tags/{table}/{id}?type=` | | `view` on the record |
| `PUT /api/_tags/{table}/{id}` | `{ tags: [ids or names], type? }` | `view` + `update` on the record; `create` on `Tag` for new names |
| `POST /api/_tags/{table}/{id}/attach` | same | same |
| `POST /api/_tags/{table}/{id}/detach` | same | `view` + `update` on the record |

- **Deny by default.** No policy, a missing method, an error or any answer but `true` denies. The installer's `app/policies/tag.policy.ts` denies everything until you edit it.
- **The same 404** for an unlisted table, a malformed id, a missing, trashed or other team's record, a record you may not view, and for a missing, other team's or hidden tag. In a body, such a tag is the issue `unknown_tag`.
- **Hidden tags stay put:** a sync or detach changes only links to tags the caller may `view`.
- **Paging over visible tags only:** `meta.next_cursor` comes from tags the reader may view; pass it back as `cursor`.
- **Hidden names answer like missing ones** when attaching by name; a tag its creator couldn't view is never kept.
- **Without a team** (tenancy on), every route answers `403 tags_tenant_required`.
- `type=` (empty) lists untyped tags; `q` is the start of a name.
- **Keep `view` and `create` consistent per type:** whoever may create tags of a type learns which names of it are taken. Give hidden tags their own type. Other residual risks: [`RFC.md`](RFC.md) §6.

## Names and slugs

Names are kept as typed (NFC, trimmed, spaces collapsed, at most 100 characters) and refused if they contain control, bidi, zero-width or private-use characters. Slugs are derived: NFKC (so `ＰａｙＰａｌ` is `paypal`), lower case, invisible characters removed, accents folded on Latin letters (`Crème` → `creme`), punctuation and emoji as `-`, and one script per slug: `pаypal` with a Cyrillic `а` is refused. Non-Latin tags keep their letters (`работа`, `東京-tokyo`). Slugs are never sent: they always follow the name (also on rename). The same slug in the same type is the same tag (`409 tags_duplicate`), never `-2`. Details: [`RFC.md`](RFC.md) §4.

## Not in 0.1

The UI widgets, `?include=tags` and `filter[tags]` on the generated CRUD API, `withoutTags`, translatable names, changing a tag's type, and domain events for link changes. Each is blocked on a framework seam listed in [`RFC.md`](RFC.md) §9.

## Development

```text
npm ci
npm run ci      # Biome, tsc, Vitest with coverage (SQLite and PGlite in process, no Docker), tsdown
```

## Author

Strutvane is created and maintained by **Vishwajit Mall** — [@vishwajitvm](https://github.com/vishwajitvm) · vishwajitmall50@gmail.com

Trademarks: see [TRADEMARKS.md](TRADEMARKS.md).

## License

[MIT](LICENSE) © Vishwajit Mall. See also [TRADEMARKS.md](TRADEMARKS.md).

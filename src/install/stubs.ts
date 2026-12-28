/**
 * The files the tags package writes into an app: `config/tags.ts`, the tag policy, the `tags`
 * migration (installer) and one pivot migration per taggable table (`node strut tags:pivot`).
 * The app owns them afterwards (the Laravel way).
 *
 * The `tags` migration's file name carries a fixed timestamp, so installing twice (or in any order
 * with other packages) never creates a second copy: the installer only writes it when it is
 * missing.
 *
 * @module
 */
import { TABLE_NAME } from '../names.ts'

/** Where the installer writes the config file, relative to the app root. */
export const CONFIG_PATH = 'config/tags.ts'

/** Where the installer writes the tag policy. */
export const POLICY_PATH = 'app/policies/tag.policy.ts'

/** The `tags` migration's file name (without folder). */
export const MIGRATION_FILE_NAME = '2026_12_13_000000_create_tags_table.ts'

/** Where the installer writes the `tags` migration, relative to the app root. */
export const MIGRATION_PATH: string = `database/migrations/${MIGRATION_FILE_NAME}`

/**
 * The config file's source: plain data, so it can be cached with `node strut config:cache`.
 *
 * @example
 * await fs.write(CONFIG_PATH, CONFIG_SOURCE)
 */
export const CONFIG_SOURCE: string = `// Tags (@strutvane/tags): typed, per-team tags on the models listed below.
// Every value has a safe default; delete what you don't change.
//
// Each listed table needs its pivot table: node strut tags:pivot <table>, then node strut migrate.
// Who may list, create, rename and delete tags: app/policies/tag.policy.ts. Changing a record's
// tags needs update on that record under its own model's policy.
import { defineConfig } from '@strutvane/framework'

export default defineConfig(() => ({
  /** Taggable tables, for example: posts: {}, invoices: { model: 'Invoice' } */
  models: {},
  /** Tag types allowed besides untyped tags, for example ['topic', 'colour']; null allows any. */
  types: null,
  /** Scripts slugs may use, for example ['Latin']; null allows any single script. */
  scripts: null,
  /** The most tags one record may carry. */
  maxTagsPerRecord: 50,
  /** Where the JSON API is served (its last segment starts with _ so it never meets a resource). */
  path: '/api/_tags',
}))
`

/**
 * The tag policy's source: denies everyone until the app says who may do what.
 *
 * @example
 * await fs.write(POLICY_PATH, POLICY_SOURCE)
 */
export const POLICY_SOURCE: string = `// Who may see and manage tags (@strutvane/tags). Deny by default: nobody may, until you say who.
// Tags are per team (tenant): every check below already runs inside the caller's team.
//
//   viewAny  GET /api/_tags (the team's tag list)
//   view     one tag; a tag you may not view can't be seen on a record or attached to one
//   create   POST /api/_tags, and attaching a tag by a name that doesn't exist yet; it sees the
//            would-be tag ({ type, name, slug }), so you can limit who creates which type
//   update   PATCH /api/_tags/<id> (rename, reorder): a rename shows on every record using it
//   delete   DELETE /api/_tags/<id> (removes it from every record)
//
// Keep view and create consistent per type: someone who may create tags of a type learns which
// names of that type are taken, even ones view hides from them. Give hidden tags their own type.
//
// Changing a record's tags (PUT /api/_tags/<table>/<id>, …/attach, …/detach) also needs update on
// that record under its model's own policy.
import type { AuthUser } from '@strutvane/framework'

interface TagRow {
  readonly id: number
  readonly type: string | null
  readonly name: string
  readonly slug: string
}

interface TagDraft {
  readonly type: string | null
  readonly name: string
  readonly slug: string
}

export default class TagPolicy {
  viewAny(user: AuthUser | null): boolean {
    // For example: return user !== null
    void user
    return false
  }

  view(user: AuthUser | null, tag: TagRow): boolean {
    // For example: return user !== null
    void user
    void tag
    return false
  }

  create(user: AuthUser | null, tag: TagDraft): boolean {
    // For example: return user !== null && user.roles.includes('editor') && tag.type !== 'priority'
    // With teams, check the role the user holds in the current team.
    void user
    void tag
    return false
  }

  update(user: AuthUser | null, tag: TagRow): boolean {
    void user
    void tag
    return false
  }

  delete(user: AuthUser | null, tag: TagRow): boolean {
    void user
    void tag
    return false
  }
}
`

const TENANT_COLUMN = /^[a-z][a-z0-9_]{0,62}$/

function tenantLine(tenancy: boolean, column: string): string {
  if (!TENANT_COLUMN.test(column))
    throw new TypeError('The tenant column must be a lowercase column name, such as tenant_id.')
  return tenancy ? `        t.tenant('${column}')\n` : ''
}

/**
 * The `tags` migration's source. With tenancy on, the table gets the tenant column, so the ORM
 * scopes it, its unique index becomes `(tenant, type, slug)` and PostgreSQL enables row-level
 * security for it (ADR-0007).
 *
 * `type` is `''` for an untyped tag rather than NULL: a unique index treats NULLs as distinct on
 * every engine, so `(NULL, 'news')` could be stored twice.
 *
 * @example
 * await fs.write(MIGRATION_PATH, migrationSource(true))
 */
export function migrationSource(tenancy: boolean, column = 'tenant_id'): string {
  return `import { migration } from '@strutvane/framework/schema'

// The tags of @strutvane/tags: one row per tag, unique by (type, slug) within a team. type is ''
// for untyped tags (NULLs would not be unique). Records link to tags through one pivot table per
// taggable model (node strut tags:pivot <table>). { internal: true }: no generated API or screen;
// tags are written only through @strutvane/tags, which normalises names and slugs.
export default migration({
  up(schema) {
    schema.create(
      'tags',
      (t) => {
        t.id()
${tenantLine(tenancy, column)}        t.string('type', 64).default('')
        t.string('name', 255)
        t.string('slug', 255)
        t.integer('sort_order').default(0)
        t.timestamps()
        t.unique(['type', 'slug'])
        t.index(['type', 'sort_order'])
      },
      { internal: true },
    )
  },
  down(schema) {
    schema.dropIfExists('tags')
  },
})
`
}

/**
 * What a pivot migration is generated from.
 *
 * @example
 * const spec: PivotSpec = { table: 'posts', pivot: 'post_tag', foreignKey: 'post_id', keyKind: 'id', tenancy: true, tenantColumn: 'tenant_id' }
 */
export interface PivotSpec {
  /** The taggable table. */
  readonly table: string
  /** The pivot table (`post_tag`). */
  readonly pivot: string
  /** The pivot's key to the taggable row (`post_id`). */
  readonly foreignKey: string
  /** The taggable table's primary key: `t.id()` or `t.uuid('id').primary()`. */
  readonly keyKind: 'id' | 'uuid'
  /** Whether the app uses tenancy (the pivot then carries the tenant column). */
  readonly tenancy: boolean
  readonly tenantColumn?: string
}

/**
 * A pivot migration's source: a pure pivot (two foreign keys, the tenant column, `id`), both keys
 * cascading on delete, so a deleted record or tag leaves no link behind. Between tenant tables the
 * schema builder makes both keys composite `(tenant, key)`, so the database itself refuses a link
 * from one team's record to another team's tag.
 *
 * @example
 * pivotMigrationSource({ table: 'posts', pivot: 'post_tag', foreignKey: 'post_id', keyKind: 'id', tenancy: false })
 */
export function pivotMigrationSource(spec: PivotSpec): string {
  for (const name of [spec.table, spec.pivot, spec.foreignKey])
    if (!TABLE_NAME.test(name))
      throw new TypeError(`"${name}" is not a valid table or column name (lowercase, digits, _).`)
  const key = spec.keyKind === 'uuid' ? 'foreignUuid' : 'foreignId'
  return `import { migration } from '@strutvane/framework/schema'

// The links between ${spec.table} and tags (@strutvane/tags), written by node strut tags:pivot ${spec.table}.
// A pure pivot: both keys cascade on delete, so deleting a record or a tag removes its links.
// { internal: true }: no generated API; links are changed only through @strutvane/tags, which
// checks update on the record.
export default migration({
  up(schema) {
    schema.create(
      '${spec.pivot}',
      (t) => {
        t.id()
${tenantLine(spec.tenancy, spec.tenantColumn ?? 'tenant_id')}        t.${key}('${spec.foreignKey}').constrained('${spec.table}').cascadeOnDelete()
        t.foreignId('tag_id').constrained('tags').cascadeOnDelete()
        t.unique(['${spec.foreignKey}', 'tag_id'])
        t.index(['tag_id'])
      },
      { internal: true },
    )
  },
  down(schema) {
    schema.dropIfExists('${spec.pivot}')
  },
})
`
}

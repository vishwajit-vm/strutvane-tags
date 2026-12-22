/**
 * The name rules for every identifier the tags package accepts or derives: taggable tables, pivot
 * tables and their keys, tag types, model (policy) names and record keys.
 *
 * **Why so strict?** These names reach SQL as identifiers (pivot and key names), policy discovery
 * by model name, and JSON a client iterates. Anything outside the patterns is refused, never
 * escaped.
 *
 * @module
 */

/** A table name, as `config/tags.ts` lists it (`posts`, `order_lines`). */
export const TABLE_NAME: RegExp = /^[a-z][a-z0-9_]{0,62}$/

/** A tag type (`topic`, `colour`, `cost-centre`). Untyped tags have no type. */
export const TYPE_NAME: RegExp = /^[a-z][a-z0-9_-]{0,63}$/

/** A model class name: PascalCase, the shape the framework's policy discovery accepts. */
export const MODEL_NAME: RegExp = /^[A-Z][A-Za-z0-9]{0,99}$/

/** A record key in a URL: an integer id or a UUID. */
export const RECORD_KEY: RegExp =
  /^(?:[1-9][0-9]{0,14}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

/** A tag id in a URL or a body: a positive integer (`t.id()`), a safe JavaScript integer. */
export const TAG_ID: RegExp = /^[1-9][0-9]{0,14}$/

/**
 * Framework and identity tables that can't be made taggable: their own packages own them, and in a
 * tenancy app most are global (`users`), so a tag route over them would answer for rows of every
 * team. A copy of the framework's internal list (its `isInternalTable` is not exported, still on 0.5.8,
 * RFC §9), plus `team_*` tables.
 */
export const INTERNAL_TABLES: ReadonlySet<string> = new Set([
  'migrations',
  'seeders',
  'users',
  'sessions',
  'cache',
  'cache_locks',
  'jobs',
  'job_batches',
  'job_batch_jobs',
  'failed_jobs',
  'queue_locks',
  'queue_outbox',
  'queue_completed',
  'notifications',
  'schedule_locks',
  'password_reset_tokens',
  'personal_access_tokens',
  'passkeys',
  'roles',
  'permissions',
  'user_roles',
  'role_permissions',
  'team_members',
  'team_invitations',
  'teams',
  'audit_events',
  'strutvane_migrations',
])

/**
 * Is `table` a framework or identity table (never taggable)?
 *
 * @example
 * isInternalTable('team_members') // true
 */
export function isInternalTable(table: string): boolean {
  return INTERNAL_TABLES.has(table) || table.startsWith('team_')
}

/** The tags table. */
export const TAGS_TABLE = 'tags'

/** The pivot column pointing at the tag. */
export const TAG_KEY = 'tag_id'

/**
 * The singular of a table name, exactly as the framework's ORM derives it for `belongsToMany`
 * defaults (`posts` → `post`, `categories` → `category`, `addresses` → `address`), so the pivot
 * this package names is the one `belongsToMany(Tag)` finds without arguments. The framework's
 * `relationSingular` is internal (still on 0.5.8; RFC §9).
 *
 * @example
 * tableSingular('categories') // 'category'
 */
export function tableSingular(table: string): string {
  if (table.endsWith('ies')) return `${table.slice(0, -3)}y`
  if (table.endsWith('ses')) return table.slice(0, -2)
  return table.endsWith('s') ? table.slice(0, -1) : table
}

/**
 * The pivot table and key for a taggable table, Laravel's convention: the two singulars in
 * alphabetical order (`post_tag`, `tag_zebra`), the parent key `<singular>_id`.
 *
 * @example
 * pivotFor('posts') // { pivot: 'post_tag', foreignKey: 'post_id' }
 */
export function pivotFor(table: string): { readonly pivot: string; readonly foreignKey: string } {
  const own = tableSingular(table)
  return { pivot: [own, 'tag'].sort().join('_'), foreignKey: `${own}_id` }
}

/**
 * The model class name for a table, the way the framework names models: singular, PascalCase
 * (`order_lines` → `OrderLine`). An app whose model is named differently sets `model` for the
 * table in `config/tags.ts`.
 *
 * @example
 * modelNameFor('order_lines') // 'OrderLine'
 */
export function modelNameFor(table: string): string {
  const words = table.split('_').filter((word) => word !== '')
  const last = words.pop() ?? table
  return [...words, tableSingular(last)]
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join('')
}

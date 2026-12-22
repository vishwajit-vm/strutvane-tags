/**
 * The one bridge from the framework's ORM to the narrow shapes this package uses.
 *
 * **Why a bridge?** `Model(table)` is typed against the app's generated `TableRegistry`, which a
 * package can't see (and must not augment: the app's own generated types declare `tags` and the
 * pivots too, and two declarations would conflict). So the package calls `Model` through this one
 * audited cast and describes only the members it calls. At runtime it is the real ORM: tenant
 * scope, row-level security on PostgreSQL, casts, typed keys, the connection of the current app.
 *
 * @module
 */
import { Model } from '@strutvane/framework/database'
import { TAG_KEY, TAGS_TABLE } from './names.ts'

/** A row as a model instance: its columns as properties. */
export type ModelRow = Readonly<Record<string, unknown>>

/** A saved row this package may change (a tag). */
export interface MutableRow {
  readonly [column: string]: unknown
  save(): Promise<unknown>
  delete(): Promise<void>
}

/**
 * The query-builder members this package uses.
 *
 * @example
 * const found = await Tag.query().where('type', 'topic').whereIn('slug', ['news']).get()
 */
export interface RowQuery<TRow = ModelRow> {
  where(column: string, value: unknown): RowQuery<TRow>
  where(column: string, operator: '<' | '>' | '=', value: unknown): RowQuery<TRow>
  where(group: (query: RowQuery<TRow>) => void): RowQuery<TRow>
  orWhere(group: (query: RowQuery<TRow>) => void): RowQuery<TRow>
  whereIn(column: string, values: readonly unknown[]): RowQuery<TRow>
  whereStartsWith(column: string, prefix: string): RowQuery<TRow>
  orderBy(column: string, direction: 'asc' | 'desc'): RowQuery<TRow>
  limit(count: number): RowQuery<TRow>
  offset(count: number): RowQuery<TRow>
  withTrashed(): RowQuery<TRow>
  get(): Promise<TRow[]>
  first(): Promise<TRow | undefined>
  find(key: unknown): Promise<TRow | undefined>
  count(): Promise<number>
}

/** A column of the app's schema snapshot, as far as this package reads it. */
export interface ColumnFacts {
  readonly kind: string
  readonly tenant?: boolean
}

/**
 * The model-class members this package uses.
 *
 * @example
 * await Tag.forceCreate({ type: '', name: 'News', slug: 'news', sort_order: 0 })
 */
export interface RowModel<TRow = ModelRow> {
  readonly table: string
  query(): RowQuery<TRow>
  forceCreate(input: Readonly<Record<string, unknown>>): Promise<TRow>
  transaction<T>(work: () => Promise<T>): Promise<T>
  /** The table's facts from the app's schema snapshot. */
  info(): { readonly columns: ReadonlyMap<string, ColumnFacts> }
}

/**
 * The tag links of one record: the framework's `belongsToMany` relation over its pivot.
 *
 * @example
 * await links.attach([1, 2])
 */
export interface TagLinks {
  attach(ids: readonly number[]): Promise<void>
  detach(ids?: readonly number[]): Promise<number>
  orderBy(column: string, direction: 'asc' | 'desc'): TagLinks
  get(): Promise<MutableRow[]>
}

/**
 * A record of a taggable table, with its tag links. The relation method is called `tagLinks`, not
 * `tags`, so it never collides with an app's own `tags` relation or a `tags` column.
 */
export interface TaggableRow {
  readonly [column: string]: unknown
  tagLinks(): TagLinks
}

/**
 * An app's model class, as far as registering it needs (`Post`, a class from `Model('posts')`).
 *
 * @example
 * const model: ModelClassLike = Post
 */
export interface ModelClassLike {
  readonly table: string
  readonly prototype: object
}

type ModelConstructor = new () => { belongsToMany(...args: readonly unknown[]): unknown }
type UntypedModel = (
  table: string,
  options?: Readonly<Record<string, unknown>>,
) => ModelConstructor & RowModel<MutableRow>

const untyped = Model as unknown as UntypedModel

/**
 * A model class for `table` (the real ORM `Model`), described by {@link RowModel}.
 *
 * @example
 * const Post = rowModel('posts')
 */
export function rowModel(table: string): RowModel<MutableRow> {
  return untyped(table)
}

/**
 * The `Tag` model over the `tags` table.
 *
 * @example
 * const Tag = tagModel()
 */
export function tagModel(): RowModel<MutableRow> {
  return untyped(TAGS_TABLE)
}

/**
 * A model class over a taggable table whose instances have `tagLinks()`, the framework's own
 * `belongsToMany(Tag, pivot, foreignKey, 'tag_id')`. Linking then gets everything the ORM does
 * for pivots: one transaction, typed keys, every tag id checked visible in the current tenant
 * before it is linked, the tenant column filled and scoped on the pivot, already-linked ids
 * skipped (so retries are safe).
 *
 * @example
 * const Post = taggableModel('posts', 'post_tag', 'post_id', tagModel())
 * const post = await Post.query().find(1)
 * await post?.tagLinks().attach([3])
 */
export function taggableModel(
  base: string | ModelClassLike,
  pivot: string,
  foreignKey: string,
  tag: RowModel<MutableRow>,
): RowModel<TaggableRow> {
  // The app's own class, when registered, is extended: its static options, global scopes and
  // connection are inherited (the ORM reads them through the class chain).
  const Base = typeof base === 'string' ? untyped(base) : (base as unknown as ModelConstructor)
  class Taggable extends Base {
    tagLinks(): unknown {
      return this.belongsToMany(tag, pivot, foreignKey, TAG_KEY)
    }
  }
  return Taggable as unknown as RowModel<TaggableRow>
}

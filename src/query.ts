/**
 * Query helpers: records with any, or all, of the given tags (spatie's `withAnyTags` /
 * `withAllTags`).
 *
 * They add the ORM's own `whereHas` on the model's tag relation, so the subquery gets the tag
 * table's tenant scope and the pivot's tenant condition, and the database does the filtering
 * (`EXISTS`, never a list of ids). The relation is the app's: one line on the model,
 *
 * ```ts
 * tags() { return this.belongsToMany(Tag, 'post_tag') }
 * ```
 *
 * because a package can't add a relation to an app's model class, and the ORM refuses raw SQL
 * over tenant tables (RFC §9 gap 2).
 *
 * Tags are given as names or slugs (normalised by the RFC §4 rules, so `Release Notes` and
 * `release-notes` match the same tag) or as ids, not both in one call.
 *
 * @module
 */
import { invalid, issue } from './errors.ts'
import { MAX_REFS } from './input.ts'
import { TYPE_NAME } from './names.ts'
import { slugFor } from './slug.ts'

/** The members of a tag subquery the helpers use. */
export interface TagConstraint {
  where(column: string, value: unknown): unknown
  whereIn(column: string, values: readonly unknown[]): unknown
}

/**
 * Any query builder of a model with a tag relation (the app's `Post.query()`).
 *
 * @example
 * const query: TaggableQuery = Post.query()
 */
export interface TaggableQuery {
  whereHas(name: string, constrain: (query: TagConstraint) => void): unknown
}

/**
 * Options of the helpers.
 *
 * @example
 * const options: TagQueryOptions = { type: 'topic', relation: 'tags' }
 */
export interface TagQueryOptions {
  /** Only tags of this type (`null`: untyped). Default: any type. */
  readonly type?: string | null
  /** The model's relation method. Default `tags`. */
  readonly relation?: string
}

/** A tag to match: a name or slug, an id, or a tag with an `id`. */
export type TagMatch = string | number | { readonly id: number }

/**
 * Records with at least one of `tags`. An empty list matches nothing.
 *
 * @throws TagsError `tags_validation_failed` for a malformed name, id or type
 * @example
 * await withAnyTags(Post.query(), ['security', 'release-notes'], { type: 'topic' }).get()
 */
export function withAnyTags<Q extends TaggableQuery>(
  query: Q,
  tags: readonly TagMatch[],
  options: TagQueryOptions = {},
): Q {
  const match = matchOf(tags, options)
  query.whereHas(match.relation, (sub) => constrain(sub, match.values, match))
  return query
}

/**
 * Records with every one of `tags` (one `EXISTS` per tag). An empty list adds no condition.
 *
 * @throws TagsError `tags_validation_failed` for a malformed name, id or type
 * @example
 * await withAllTags(Post.query(), ['security', 'release-notes']).get()
 */
export function withAllTags<Q extends TaggableQuery>(
  query: Q,
  tags: readonly TagMatch[],
  options: TagQueryOptions = {},
): Q {
  const match = matchOf(tags, options)
  for (const value of match.values)
    query.whereHas(match.relation, (sub) => constrain(sub, [value], match))
  return query
}

interface Match {
  readonly relation: string
  readonly column: 'id' | 'slug'
  readonly values: readonly (string | number)[]
  readonly type: string | undefined
}

function constrain(sub: TagConstraint, values: readonly (string | number)[], match: Match): void {
  sub.whereIn(match.column, values)
  if (match.type !== undefined) sub.where('type', match.type)
}

function matchOf(tags: readonly TagMatch[], options: TagQueryOptions): Match {
  const relation = options.relation ?? 'tags'
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(relation))
    throw invalid([issue(['relation'], 'invalid_name', {}, 'relation')])
  let type: string | undefined
  if (options.type === null || options.type === '') type = ''
  else if (options.type !== undefined) {
    if (!TYPE_NAME.test(options.type)) throw invalid([issue(['type'], 'invalid_name', {}, 'type')])
    type = options.type
  }
  if (!Array.isArray(tags) || tags.length > MAX_REFS)
    throw invalid([issue(['tags'], 'too_many', { max: MAX_REFS })])
  const ids: number[] = []
  const slugs: string[] = []
  tags.forEach((tag: TagMatch, index) => {
    const value = typeof tag === 'object' && tag !== null ? tag.id : tag
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) ids.push(value)
    else if (typeof value === 'string') {
      const slug = value.length > 1000 ? undefined : slugFor(value)
      if (slug?.ok !== true) throw invalid([issue(['tags', index], 'invalid_type', {}, 'tag')])
      slugs.push(slug.value)
    } else throw invalid([issue(['tags', index], 'invalid_type', {}, 'tag')])
  })
  if (ids.length > 0 && slugs.length > 0) throw invalid([issue(['tags'], 'mixed_refs')])
  return ids.length > 0
    ? { relation, column: 'id', values: [...new Set(ids)], type }
    : { relation, column: 'slug', values: [...new Set(slugs)], type }
}

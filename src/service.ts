/**
 * The tag service: tags and a record's links to them, for app code and for the HTTP API.
 *
 * App code is trusted like the ORM: the service checks input but **not policies**. The HTTP API
 * passes a {@link TagGuard} built from the app's policies, so the same code path decides what a
 * caller may see and create; app code gets {@link OPEN_GUARD}. Every query runs in the caller's
 * tenant scope through the ORM (RLS on PostgreSQL, composite foreign keys on every engine).
 *
 * Failure scenarios, named:
 * - **Two writers create the same tag at once:** the unique `(tenant, type, slug)` index decides;
 *   each create runs in its own savepoint, so the loser re-reads the winner's tag (find-or-create)
 *   or answers `tags_duplicate` (an explicit create).
 * - **Two writers attach the same link at once:** the unique `(record, tag)` index decides; the
 *   loser re-reads the links and succeeds when they are all there (attach is idempotent).
 * - **A later step fails** (the per-record cap, a hidden tag): links and the tags created for them
 *   are written in one transaction and rolled back together.
 * - **The record is not in the caller's tenant, is trashed or is missing:** `tags_not_found`.
 *
 * @module
 */

import { invalid, issue, isUniqueViolation, TagsError } from './errors.ts'
import {
  checkCreate,
  checkRefs,
  checkType,
  checkUpdate,
  MAX_REFS,
  type TagChange,
  type TagFields,
  type TagRef,
} from './input.ts'
import { RECORD_KEY, TAG_ID, TYPE_NAME } from './names.ts'
import {
  type ModelRow,
  type MutableRow,
  type RowModel,
  type TaggableRow,
  taggableModel,
  tagModel,
} from './orm.ts'
import type { TaggableSettings, TagsSettings } from './settings.ts'
import { slugFor } from './slug.ts'

/**
 * A tag as the API serves it and policies see it (`type` is `null` for an untyped tag).
 *
 * @example
 * const tag: TagView = { id: 3, type: 'topic', name: 'Security', slug: 'security', order: 0 }
 */
export interface TagView {
  readonly id: number
  readonly type: string | null
  readonly name: string
  readonly slug: string
  readonly order: number
}

/**
 * Who may see which tags, and whether new tags may be created on the way: the HTTP API builds one
 * from the app's policies; app code uses {@link OPEN_GUARD}.
 *
 * @example
 * const guard: TagGuard = { visible: async (tag) => tag.type !== 'internal', mayCreate: async () => false }
 */
export interface TagGuard {
  visible(tag: TagView): Promise<boolean>
  mayCreate(): Promise<boolean>
}

/** The guard of app code: every tag of the tenant is visible, and missing names are created. */
export const OPEN_GUARD: TagGuard = Object.freeze({
  visible: async (): Promise<boolean> => true,
  mayCreate: async (): Promise<boolean> => true,
})

/**
 * A record, for app code: a model instance of a taggable table, or `{ table, id }`.
 *
 * @example
 * const ref: RecordRef = { table: 'posts', id: 42 }
 */
export type RecordRef = object | { readonly table: string; readonly id: string | number }

/**
 * Options of the link methods. `type` applies to names (default: untyped), limits `sync` and
 * detach-all to that type, and requires every referenced tag to be of that type.
 *
 * @example
 * const options: LinkOptions = { type: 'topic' }
 */
export interface LinkOptions {
  readonly type?: string | null
  readonly guard?: TagGuard
}

/**
 * What a link change did, and the record's (visible) tags afterwards.
 *
 * @example
 * const result: LinkResult = { attached: 1, detached: 0, tags: [] }
 */
export interface LinkResult {
  readonly attached: number
  readonly detached: number
  readonly tags: readonly TagView[]
}

/**
 * One page of tags.
 *
 * @example
 * const page: TagPage = { data: [], page: 1, limit: 25, hasMore: false }
 */
export interface TagPage {
  readonly data: readonly TagView[]
  readonly page: number
  readonly limit: number
  readonly hasMore: boolean
}

/**
 * Filters for {@link TagService.list}. `type: null` lists untyped tags; `search` is a prefix of
 * the slug (normalised like a name).
 *
 * @example
 * const filters: ListOptions = { type: 'topic', search: 'sec', page: 1, limit: 25 }
 */
export interface ListOptions {
  readonly type?: string | null
  readonly search?: string
  readonly page?: number
  readonly limit?: number
}

/** Tags one page lists by default, and at most. */
export const DEFAULT_PAGE_SIZE = 25
export const MAX_PAGE_SIZE = 100
/** The deepest page (offset paging over a team's vocabulary). */
export const MAX_PAGE = 1000

type Mode = 'attach' | 'detach' | 'sync'

/**
 * The service (see the module docs).
 *
 * @example
 * const service = new TagService(resolveSettings({ models: { posts: {} } }))
 * await service.attach(post, ['News'])
 */
export class TagService {
  /** The resolved settings. */
  readonly settings: TagsSettings
  readonly #tag: RowModel<MutableRow>
  readonly #models = new Map<string, RowModel<TaggableRow>>()

  constructor(settings: TagsSettings, tag: RowModel<MutableRow> = tagModel()) {
    this.settings = settings
    this.#tag = tag
  }

  /**
   * The settings of a taggable table.
   *
   * @throws TagsError `tags_not_taggable` when the table isn't listed in `config/tags.ts`
   * @example
   * service.taggable('posts').pivot // 'post_tag'
   */
  taggable(table: string): TaggableSettings {
    const found = Object.hasOwn(this.settings.models, table)
      ? this.settings.models[table]
      : undefined
    if (found === undefined)
      throw new TagsError('tags_not_taggable', {
        message: 'This table is not listed under models in config/tags.ts.',
      })
    return found
  }

  /**
   * A record of a taggable table by key, in the current tenant (`undefined` when missing, trashed,
   * another tenant's, or the key isn't one).
   *
   * @example
   * await service.record('posts', '42')
   */
  async record(table: string, key: string | number): Promise<TaggableRow | undefined> {
    const model = this.#model(this.taggable(table))
    const value = keyOf(key)
    if (value === undefined) return undefined
    try {
      return await model.query().find(value)
    } catch (error) {
      // A key the engine can't compare with the table's key type (a UUID for an integer id).
      if (error instanceof Error && error.name === 'CastError') return undefined
      throw error
    }
  }

  /**
   * One page of the tenant's tags, ordered by `order`, then id.
   *
   * @example
   * await service.list({ type: 'topic', search: 'sec' })
   */
  async list(options: ListOptions = {}): Promise<TagPage> {
    const page = bounded(options.page ?? 1, 1, MAX_PAGE, 'page')
    const limit = bounded(options.limit ?? DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE, 'limit')
    let query = this.#tag.query()
    // A filter, not a write: a type outside `types` simply lists nothing.
    if (options.type !== undefined) query = query.where('type', filterType(options.type))
    if (options.search !== undefined) {
      const prefix = slugFor(options.search)
      if (!prefix.ok) throw invalid([issue(['search'], prefix.issue, {}, 'search')])
      query = query.whereStartsWith('slug', prefix.value)
    }
    const rows = await query
      .orderBy('sort_order', 'asc')
      .orderBy('id', 'asc')
      .offset((page - 1) * limit)
      .limit(limit + 1)
      .get()
    return { data: rows.slice(0, limit).map(viewOf), page, limit, hasMore: rows.length > limit }
  }

  /**
   * A tag by id, in the current tenant.
   *
   * @example
   * await service.find(3)
   */
  async find(id: number): Promise<TagView | undefined> {
    const row = await this.tagRow(id)
    return row === undefined ? undefined : viewOf(row)
  }

  /**
   * The tag row by id (the ORM instance, for updates), in the current tenant.
   *
   * @example
   * await service.tagRow(3)
   */
  async tagRow(id: number | string): Promise<MutableRow | undefined> {
    const text = String(id)
    if (!TAG_ID.test(text)) return undefined
    return this.#tag.query().find(Number(text))
  }

  /**
   * Create a tag (`{ name, type?, slug?, order? }`).
   *
   * @throws TagsError `tags_validation_failed`, `tags_duplicate`
   * @example
   * await service.create({ name: 'Security', type: 'topic' })
   */
  async create(input: unknown): Promise<TagView> {
    const fields = checkCreate(input, this.settings)
    try {
      return viewOf(await this.#insert(fields))
    } catch (error) {
      if (isUniqueViolation(error)) throw new TagsError('tags_duplicate')
      throw error
    }
  }

  /**
   * Rename or reorder a tag (`{ name?, slug?, order? }`); a new name re-derives the slug unless
   * one is given.
   *
   * @throws TagsError `tags_not_found`, `tags_validation_failed`, `tags_duplicate`
   * @example
   * await service.update(3, { name: 'Security advisories' })
   */
  async update(id: number | string, input: unknown): Promise<TagView> {
    const change = checkUpdate(input, this.settings)
    const row = await this.tagRow(id)
    if (row === undefined) throw new TagsError('tags_not_found')
    return this.apply(row, change)
  }

  /**
   * Apply a checked change to a loaded tag row.
   *
   * @throws TagsError `tags_duplicate`
   * @example
   * await service.apply(row, { order: 2 })
   */
  async apply(row: MutableRow, change: TagChange): Promise<TagView> {
    Object.assign(row, {
      ...(change.name === undefined ? {} : { name: change.name }),
      ...(change.slug === undefined ? {} : { slug: change.slug }),
      ...(change.order === undefined ? {} : { sort_order: change.order }),
    })
    try {
      await this.#tag.transaction(() => row.save())
    } catch (error) {
      if (isUniqueViolation(error)) throw new TagsError('tags_duplicate')
      throw error
    }
    return viewOf(row)
  }

  /**
   * Delete a tag; its links to every record go with it (foreign keys cascade). Resolves `false`
   * when there was no such tag in the tenant.
   *
   * @example
   * await service.delete(3)
   */
  async delete(id: number | string): Promise<boolean> {
    const row = await this.tagRow(id)
    if (row === undefined) return false
    await row.delete()
    return true
  }

  /**
   * The tags with these names in a type (default untyped), created when missing.
   *
   * @example
   * await service.findOrCreate(['Security', 'News'], { type: 'topic' })
   */
  async findOrCreate(names: readonly string[], options: LinkOptions = {}): Promise<TagView[]> {
    const refs = checkRefs(names, this.settings)
    const type = checkType(options.type, this.settings)
    return this.#tag.transaction(() =>
      this.resolve(refs, type, { create: true, guard: options.guard ?? OPEN_GUARD }),
    )
  }

  /**
   * A record's tags (those the guard lets through), ordered by `order`, then id.
   *
   * @example
   * await service.of(post, { type: 'topic' })
   */
  async of(record: RecordRef, options: LinkOptions = {}): Promise<TagView[]> {
    const type = checkType(options.type, this.settings)
    return this.visibleTags(await this.#recordOf(record), type, options.guard ?? OPEN_GUARD)
  }

  /**
   * Link tags (ids or names; missing names are created) to a record. Already-linked tags are
   * skipped, so a retry changes nothing.
   *
   * @example
   * await service.attach(post, ['Security'], { type: 'topic' })
   */
  async attach(record: RecordRef, refs: unknown, options: LinkOptions = {}): Promise<LinkResult> {
    return this.change(await this.#recordOf(record), 'attach', checkRefs(refs, this.settings), {
      type: checkType(options.type, this.settings),
      guard: options.guard ?? OPEN_GUARD,
    })
  }

  /**
   * Unlink tags from a record; without `refs`, every tag (of `type`, when given).
   *
   * @example
   * await service.detach(post, ['Security'], { type: 'topic' })
   */
  async detach(record: RecordRef, refs?: unknown, options: LinkOptions = {}): Promise<LinkResult> {
    return this.change(
      await this.#recordOf(record),
      'detach',
      refs === undefined ? undefined : checkRefs(refs, this.settings),
      { type: checkType(options.type, this.settings), guard: options.guard ?? OPEN_GUARD },
    )
  }

  /**
   * Make a record's tags exactly `refs` (within `type`, when given); missing names are created.
   *
   * @example
   * await service.sync(post, [3, 7])
   */
  async sync(record: RecordRef, refs: unknown, options: LinkOptions = {}): Promise<LinkResult> {
    return this.change(await this.#recordOf(record), 'sync', checkRefs(refs, this.settings), {
      type: checkType(options.type, this.settings),
      guard: options.guard ?? OPEN_GUARD,
    })
  }

  /**
   * The one place links change (the public methods and the HTTP API both call it), in one
   * transaction: resolve the references (every issue at once), check the cap, then link and
   * unlink through the ORM's `belongsToMany`. Only tags the guard lets through are ever unlinked.
   *
   * @throws TagsError `tags_validation_failed`, `tags_forbidden` (a new name without `mayCreate`)
   * @example
   * await service.change(row, 'sync', refs, { type: undefined, guard })
   */
  async change(
    row: TaggableRow,
    mode: Mode,
    refs: readonly TagRef[] | undefined,
    options: { readonly type: string | undefined; readonly guard: TagGuard },
  ): Promise<LinkResult> {
    const { type, guard } = options
    return this.#tag.transaction(async () => {
      const current = (await row.tags().get()).map(viewOf)
      const linked = new Set(current.map((tag) => tag.id))
      const wanted =
        refs === undefined
          ? []
          : await this.resolve(refs, type, { create: mode !== 'detach', guard })
      let add: TagView[] = []
      let remove: TagView[] = []
      if (mode === 'attach') add = wanted.filter((tag) => !linked.has(tag.id))
      else if (mode === 'detach')
        remove =
          refs === undefined
            ? await visibleOnly(current.filter(ofType(type)), guard)
            : wanted.filter((tag) => linked.has(tag.id))
      else {
        const keep = new Set(wanted.map((tag) => tag.id))
        remove = (await visibleOnly(current.filter(ofType(type)), guard)).filter(
          (tag) => !keep.has(tag.id),
        )
        add = wanted.filter((tag) => !linked.has(tag.id))
      }
      const total = current.length - remove.length + add.length
      if (add.length > 0 && total > this.settings.maxTagsPerRecord)
        throw invalid([issue(['tags'], 'too_many_tags', { max: this.settings.maxTagsPerRecord })])
      if (remove.length > 0) await row.tags().detach(remove.map((tag) => tag.id))
      if (add.length > 0)
        await this.#link(
          row,
          add.map((tag) => tag.id),
        )
      return {
        attached: add.length,
        detached: remove.length,
        tags: await this.visibleTags(row, undefined, guard),
      }
    })
  }

  /**
   * Resolve references to tags of the current tenant, in the caller's order: ids must exist and
   * be visible, names are found by slug in `type` (untyped by default) and, with `create`,
   * created when missing. Every problem is reported at once; nothing is created unless all
   * references are fine.
   *
   * @throws TagsError `tags_validation_failed` (`unknown_tag`, `wrong_type`), `tags_forbidden`
   * @example
   * await service.resolve(refs, 'topic', { create: true, guard: OPEN_GUARD })
   */
  async resolve(
    refs: readonly TagRef[],
    type: string | undefined,
    options: { readonly create: boolean; readonly guard: TagGuard },
  ): Promise<TagView[]> {
    if (refs.length > MAX_REFS) throw invalid([issue(['tags'], 'too_many', { max: MAX_REFS })])
    const ids = refs.flatMap((ref) => (ref.kind === 'id' ? [ref.id] : []))
    const slugs = refs.flatMap((ref) => (ref.kind === 'name' ? [ref.slug] : []))
    const byId = new Map<number, TagView>()
    if (ids.length > 0)
      for (const row of await this.#tag.query().whereIn('id', ids).get()) {
        const view = viewOf(row)
        byId.set(view.id, view)
      }
    const bySlug = new Map<string, TagView>()
    if (slugs.length > 0)
      for (const row of await this.#tag
        .query()
        .where('type', type ?? '')
        .whereIn('slug', slugs)
        .get()) {
        const view = viewOf(row)
        bySlug.set(view.slug, view)
      }
    const issues = []
    const found: (TagView | TagRef)[] = []
    for (const ref of refs) {
      const tag = ref.kind === 'id' ? byId.get(ref.id) : bySlug.get(ref.slug)
      if (tag === undefined) {
        if (ref.kind === 'name' && options.create) found.push(ref)
        else issues.push(issue(['tags', ref.index], 'unknown_tag'))
        continue
      }
      // A tag the caller may not view is reported exactly like a missing one.
      if (!(await options.guard.visible(tag)))
        issues.push(issue(['tags', ref.index], 'unknown_tag'))
      else if (type !== undefined && (tag.type ?? '') !== type)
        issues.push(issue(['tags', ref.index], 'wrong_type'))
      else found.push(tag)
    }
    if (issues.length > 0) throw invalid(issues)
    if (found.some((item) => 'kind' in item) && !(await options.guard.mayCreate()))
      throw new TagsError('tags_forbidden', { message: 'Not allowed to create tags.' })
    const out: TagView[] = []
    for (const item of found)
      out.push(
        'kind' in item && item.kind === 'name'
          ? await this.#findOrInsert(item, type ?? '')
          : (item as TagView),
      )
    return out
  }

  /**
   * A record's tags that the guard lets through (of `type`, when given).
   *
   * @example
   * await service.visibleTags(row, undefined, guard)
   */
  async visibleTags(
    row: TaggableRow,
    type: string | undefined,
    guard: TagGuard,
  ): Promise<TagView[]> {
    const tags = (await row.tags().orderBy('sort_order', 'asc').orderBy('id', 'asc').get()).map(
      viewOf,
    )
    return visibleOnly(tags.filter(ofType(type)), guard)
  }

  #model(settings: TaggableSettings): RowModel<TaggableRow> {
    let model = this.#models.get(settings.table)
    if (model === undefined) {
      model = taggableModel(settings.table, settings.pivot, settings.foreignKey, this.#tag)
      this.#models.set(settings.table, model)
    }
    return model
  }

  async #recordOf(record: RecordRef): Promise<TaggableRow> {
    const { table, id } = recordKey(record)
    const row = await this.record(table, id)
    if (row === undefined) throw new TagsError('tags_not_found')
    return row
  }

  async #insert(fields: TagFields): Promise<MutableRow> {
    // Its own savepoint: a duplicate must not abort an outer transaction (PostgreSQL).
    return this.#tag.transaction(() =>
      this.#tag.forceCreate({
        type: fields.type,
        name: fields.name,
        slug: fields.slug,
        sort_order: fields.order,
      }),
    )
  }

  async #findOrInsert(ref: Extract<TagRef, { kind: 'name' }>, type: string): Promise<TagView> {
    try {
      return viewOf(await this.#insert({ name: ref.name, slug: ref.slug, type, order: 0 }))
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      // Someone created it first: use theirs.
      const winner = await this.#tag.query().where('type', type).where('slug', ref.slug).first()
      if (winner === undefined) throw error
      return viewOf(winner)
    }
  }

  async #link(row: TaggableRow, ids: readonly number[]): Promise<void> {
    try {
      await this.#tag.transaction(() => row.tags().attach(ids))
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      // Another writer linked some of them first: fine when every link now exists.
      const linked = new Set((await row.tags().get()).map((tag) => Number(tag['id'])))
      if (!ids.every((id) => linked.has(id))) throw error
    }
  }
}

/**
 * A stored tag row as a {@link TagView}.
 *
 * @example
 * viewOf({ id: 3, type: '', name: 'News', slug: 'news', sort_order: 0 }) // { id: 3, type: null, … }
 */
export function viewOf(row: ModelRow): TagView {
  const type = row['type']
  return Object.freeze({
    id: Number(row['id']),
    type: typeof type === 'string' && type !== '' ? type : null,
    name: String(row['name']),
    slug: String(row['slug']),
    order: Number(row['sort_order'] ?? 0),
  })
}

function ofType(type: string | undefined): (tag: TagView) => boolean {
  return (tag) => type === undefined || (tag.type ?? '') === type
}

async function visibleOnly(tags: readonly TagView[], guard: TagGuard): Promise<TagView[]> {
  const out: TagView[] = []
  for (const tag of tags) if (await guard.visible(tag)) out.push(tag)
  return out
}

/** Integer keys as numbers (so every engine compares them as integers), UUIDs as text. */
function keyOf(key: string | number): string | number | undefined {
  if (typeof key === 'number') return Number.isSafeInteger(key) && key > 0 ? key : undefined
  if (!RECORD_KEY.test(key)) return undefined
  return /^[1-9][0-9]{0,15}$/.test(key) ? Number(key) : key.toLowerCase()
}

function recordKey(record: RecordRef): { readonly table: string; readonly id: string | number } {
  const table = (record.constructor as { readonly table?: unknown } | undefined)?.table
  const candidate = record as { readonly table?: unknown; readonly id?: unknown }
  const name = typeof table === 'string' && table !== '' ? table : candidate.table
  const id = candidate.id
  if (typeof name !== 'string' || (typeof id !== 'string' && typeof id !== 'number'))
    throw new TagsError('tags_not_taggable', {
      message: 'Pass a saved model instance of a taggable table, or { table, id }.',
    })
  return { table: name, id }
}

function filterType(type: string | null): string {
  if (type === null || type === '') return ''
  if (!TYPE_NAME.test(type)) throw invalid([issue(['type'], 'invalid_name', {}, 'type')])
  return type
}

function bounded(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max)
    throw invalid([issue([name], 'out_of_range', { min, max }, name)])
  return value
}

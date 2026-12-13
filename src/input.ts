/**
 * Checking what callers send: a new tag, a change to a tag, a list of tag references. Shared by
 * the service (app code) and the HTTP API, so both refuse exactly the same things.
 *
 * Every check collects **all** issues before failing (RFC-0003), and nothing is copied from the
 * input except the validated fields: an unknown key (`tenant_id`, `id`, `__proto__`) is an issue,
 * never a column (mass assignment), and objects are read with `Object.keys` / `Object.hasOwn`
 * only, so an inherited or prototype key is never seen as a field.
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'
import { invalid, issue } from './errors.ts'
import { TYPE_NAME } from './names.ts'
import type { TagsSettings } from './settings.ts'
import {
  checkSlug,
  MAX_NAME_LENGTH,
  MAX_SLUG_LENGTH,
  normalizeName,
  type SlugIssue,
  slugFor,
} from './slug.ts'

/** The most tag references one call accepts. */
export const MAX_REFS = 50

/** The order range (`sort_order`). */
export const MIN_ORDER = 0
export const MAX_ORDER = 1_000_000

/**
 * A tag's own fields, validated (`type` is `''` for an untyped tag, as stored).
 *
 * @example
 * const fields: TagFields = { name: 'Release notes', slug: 'release-notes', type: 'topic', order: 0 }
 */
export interface TagFields {
  readonly name: string
  readonly slug: string
  readonly type: string
  readonly order: number
}

/**
 * A change to a tag, validated. A new name without a slug gets its slug re-derived.
 *
 * @example
 * const change: TagChange = { name: 'News', slug: 'news' }
 */
export interface TagChange {
  readonly name?: string
  readonly slug?: string
  readonly order?: number
}

/**
 * A reference to a tag: its id, or a name (with the slug it normalises to). `index` is its place
 * in the caller's list, for issue paths.
 *
 * @example
 * const ref: TagRef = { kind: 'name', name: 'News', slug: 'news', index: 0 }
 */
export type TagRef =
  | { readonly kind: 'id'; readonly id: number; readonly index: number }
  | { readonly kind: 'name'; readonly name: string; readonly slug: string; readonly index: number }

/**
 * A validated "change a record's tags" body: the references and the type (`undefined` when not
 * given: names are then untyped, and sync or detach-all cover every type).
 *
 * @example
 * const body: RefsBody = { refs: [{ kind: 'id', id: 3, index: 0 }], type: undefined }
 */
export interface RefsBody {
  readonly refs: readonly TagRef[]
  readonly type: string | undefined
}

/**
 * Check a new tag (`{ name, type?, slug?, order? }`).
 *
 * @throws TagsError `tags_validation_failed` with every issue
 * @example
 * checkCreate({ name: 'Release notes', type: 'topic' }, settings)
 */
export function checkCreate(raw: unknown, settings: TagsSettings): TagFields {
  const issues: ValidationIssue[] = []
  const body = objectOf(raw, ['name', 'type', 'slug', 'order'], issues)
  const name = body === undefined ? undefined : nameOf(body['name'], ['name'], issues, true)
  const type = body === undefined ? '' : (typeOf(body['type'], ['type'], settings, issues) ?? '')
  const order = body === undefined ? 0 : (orderOf(body['order'], ['order'], issues) ?? 0)
  let slug: string | undefined
  if (body !== undefined && body['slug'] !== undefined)
    slug = slugOf(body['slug'], ['slug'], settings, issues)
  else if (name !== undefined) slug = derived(name, ['name'], settings, issues)
  if (issues.length > 0 || name === undefined || slug === undefined) throw invalid(issues)
  return { name, slug, type, order }
}

/**
 * Check a change to a tag (`{ name?, slug?, order? }`, at least one). The type can't change.
 *
 * @throws TagsError `tags_validation_failed` with every issue
 * @example
 * checkUpdate({ name: 'News' }, settings) // { name: 'News', slug: 'news' }
 */
export function checkUpdate(raw: unknown, settings: TagsSettings): TagChange {
  const issues: ValidationIssue[] = []
  const body = objectOf(raw, ['name', 'slug', 'order'], issues)
  if (body === undefined) throw invalid(issues)
  const name = body['name'] === undefined ? undefined : nameOf(body['name'], ['name'], issues, true)
  const order = orderOf(body['order'], ['order'], issues)
  let slug: string | undefined
  if (body['slug'] !== undefined) slug = slugOf(body['slug'], ['slug'], settings, issues)
  else if (name !== undefined) slug = derived(name, ['name'], settings, issues)
  if (issues.length > 0) throw invalid(issues)
  if (Object.keys(body).length === 0) throw invalid([issue([], 'nothing_to_change')])
  return {
    ...(name === undefined ? {} : { name }),
    ...(slug === undefined ? {} : { slug }),
    ...(order === undefined ? {} : { order }),
  }
}

/**
 * Check a "change a record's tags" body: `{ tags: [ids or names], type? }`.
 *
 * @throws TagsError `tags_validation_failed` with every issue
 * @example
 * checkRefsBody({ tags: ['News', 'Security'], type: 'topic' }, settings)
 */
export function checkRefsBody(raw: unknown, settings: TagsSettings): RefsBody {
  const issues: ValidationIssue[] = []
  const body = objectOf(raw, ['tags', 'type'], issues)
  if (body === undefined) throw invalid(issues)
  const type = typeOf(body['type'], ['type'], settings, issues)
  if (body['tags'] === undefined) issues.push(issue(['tags'], 'required', {}, 'tags'))
  const refs =
    body['tags'] === undefined ? [] : (refsOf(body['tags'], ['tags'], settings, issues) ?? [])
  if (issues.length > 0) throw invalid(issues)
  return { refs, type }
}

/**
 * Check a list of references from app code (ids, names, or tag rows with an `id`).
 *
 * @throws TagsError `tags_validation_failed` with every issue
 * @example
 * checkRefs([3, 'News'], settings)
 */
export function checkRefs(raw: unknown, settings: TagsSettings): readonly TagRef[] {
  const issues: ValidationIssue[] = []
  const list = Array.isArray(raw)
    ? raw.map((item: unknown) =>
        typeof item === 'object' && item !== null && Object.hasOwn(item, 'id')
          ? (item as { readonly id: unknown }).id
          : item,
      )
    : raw
  const refs = refsOf(list, ['tags'], settings, issues)
  if (issues.length > 0 || refs === undefined) throw invalid(issues)
  return refs
}

/**
 * Check a type from app code: `undefined` stays undefined, `null` and `''` mean untyped (`''`).
 *
 * @throws TagsError `tags_validation_failed`
 * @example
 * checkType('topic', settings) // 'topic'
 */
export function checkType(raw: unknown, settings: TagsSettings): string | undefined {
  const issues: ValidationIssue[] = []
  const type = typeOf(raw === '' ? null : raw, ['type'], settings, issues)
  if (issues.length > 0) throw invalid(issues)
  return type
}

function refsOf(
  raw: unknown,
  path: readonly (string | number)[],
  settings: TagsSettings,
  issues: ValidationIssue[],
): TagRef[] | undefined {
  if (!Array.isArray(raw)) {
    issues.push(issue(path, 'invalid_type', {}, 'tags'))
    return undefined
  }
  if (raw.length > MAX_REFS) {
    issues.push(issue(path, 'too_many', { max: MAX_REFS }))
    return undefined
  }
  const refs: TagRef[] = []
  const seen = new Set<string>()
  let ids = 0
  let names = 0
  raw.forEach((item: unknown, index) => {
    const at = [...path, index]
    if (typeof item === 'number') {
      if (!Number.isSafeInteger(item) || item < 1) {
        issues.push(issue(at, 'invalid_type', {}, 'tag'))
        return
      }
      ids++
      if (!seen.has(`#${item}`)) refs.push({ kind: 'id', id: item, index })
      seen.add(`#${item}`)
      return
    }
    if (typeof item === 'string') {
      const name = nameOf(item, at, issues, false)
      const slug = name === undefined ? undefined : derived(name, at, settings, issues)
      if (name === undefined || slug === undefined) return
      names++
      if (!seen.has(slug)) refs.push({ kind: 'name', name, slug, index })
      seen.add(slug)
      return
    }
    issues.push(issue(at, 'invalid_type', {}, 'tag'))
  })
  if (ids > 0 && names > 0) issues.push(issue(path, 'mixed_refs'))
  return refs
}

function objectOf(
  raw: unknown,
  allowed: readonly string[],
  issues: ValidationIssue[],
): Readonly<Record<string, unknown>> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    issues.push(issue([], 'invalid_type', {}, 'body'))
    return undefined
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      issues.push(issue([key.slice(0, 64)], 'unknown_key'))
      continue
    }
    out[key] = (raw as Readonly<Record<string, unknown>>)[key]
  }
  return out
}

function nameOf(
  raw: unknown,
  path: readonly (string | number)[],
  issues: ValidationIssue[],
  required: boolean,
): string | undefined {
  if (raw === undefined && required) {
    issues.push(issue(path, 'required', {}, 'name'))
    return undefined
  }
  if (typeof raw !== 'string') {
    issues.push(issue(path, 'invalid_type', {}, 'name'))
    return undefined
  }
  // A cheap bound before normalising: names are at most 100 code points, each at most 2 units.
  if (raw.length > MAX_NAME_LENGTH * 8) {
    issues.push(issue(path, 'too_long', { max: MAX_NAME_LENGTH }, 'name'))
    return undefined
  }
  const name = normalizeName(raw)
  if (!name.ok) {
    issues.push(slugIssue(path, name.issue, 'name'))
    return undefined
  }
  return name.value
}

function derived(
  name: string,
  path: readonly (string | number)[],
  settings: TagsSettings,
  issues: ValidationIssue[],
): string | undefined {
  const slug = slugFor(name, settings.scripts ?? undefined)
  if (!slug.ok) {
    issues.push(slugIssue(path, slug.issue, 'name'))
    return undefined
  }
  return slug.value
}

function slugOf(
  raw: unknown,
  path: readonly (string | number)[],
  settings: TagsSettings,
  issues: ValidationIssue[],
): string | undefined {
  if (typeof raw !== 'string') {
    issues.push(issue(path, 'invalid_type', {}, 'slug'))
    return undefined
  }
  if (raw.length > MAX_SLUG_LENGTH * 4) {
    issues.push(issue(path, 'too_long', { max: MAX_SLUG_LENGTH }, 'slug'))
    return undefined
  }
  const slug = checkSlug(raw, settings.scripts ?? undefined)
  if (!slug.ok) {
    issues.push(slugIssue(path, slug.issue, 'slug'))
    return undefined
  }
  return slug.value
}

function typeOf(
  raw: unknown,
  path: readonly (string | number)[],
  settings: TagsSettings,
  issues: ValidationIssue[],
): string | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return ''
  if (typeof raw !== 'string' || !TYPE_NAME.test(raw)) {
    issues.push(issue(path, 'invalid_name', {}, 'type'))
    return undefined
  }
  if (settings.types !== null && !settings.types.includes(raw)) {
    issues.push(issue(path, 'type_not_allowed'))
    return undefined
  }
  return raw
}

function orderOf(
  raw: unknown,
  path: readonly (string | number)[],
  issues: ValidationIssue[],
): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < MIN_ORDER || raw > MAX_ORDER) {
    issues.push(issue(path, 'out_of_range', { min: MIN_ORDER, max: MAX_ORDER }, 'order'))
    return undefined
  }
  return raw
}

function slugIssue(
  path: readonly (string | number)[],
  code: SlugIssue,
  attribute: string,
): ValidationIssue {
  if (code !== 'too_long') return issue(path, code, {}, attribute)
  // A name can also be too long through its slug (NFKC expands some characters): the name's
  // limit is the one to show either way.
  return issue(
    path,
    code,
    { max: attribute === 'slug' ? MAX_SLUG_LENGTH : MAX_NAME_LENGTH },
    attribute,
  )
}

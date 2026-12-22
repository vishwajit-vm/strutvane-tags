/**
 * The strict query-string parsers. Every parameter has one documented shape, and anything else is
 * a `400 tags_invalid_query`: an unknown parameter, the same parameter twice, a limit out of
 * range, a malformed cursor, type or search. A typo must never silently widen a query. Values reach
 * SQL only as bound parameters, through the ORM.
 *
 * @module
 */
import { TagsError } from '../errors.ts'
import { TYPE_NAME } from '../names.ts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../service.ts'
import { slugFor } from '../slug.ts'

/**
 * A parsed list query (`type: null` lists untyped tags, `undefined` every type).
 *
 * @example
 * const query: ListQuery = { type: 'topic', search: 'sec', cursor: undefined, limit: 25 }
 */
export interface ListQuery {
  readonly type: string | null | undefined
  readonly search: string | undefined
  readonly cursor: string | undefined
  readonly limit: number
}

/**
 * Parse `GET <path>?type=&q=&cursor=&limit=` (`type=` with no value: untyped tags; `cursor` is
 * the `next_cursor` of the previous page).
 *
 * @throws TagsError `tags_invalid_query`
 * @example
 * parseListQuery(new URLSearchParams('type=topic&q=sec'))
 */
export function parseListQuery(params: URLSearchParams): ListQuery {
  const values = single(params, ['type', 'q', 'cursor', 'limit'])
  const q = values.get('q')
  if (q !== undefined && (q.length > 100 || !slugFor(q).ok))
    bad('q must be the start of a tag name (letters or digits, at most 100 characters)')
  return {
    type: typeParam(values.get('type')),
    search: q,
    cursor: cursorParam(values.get('cursor')),
    limit: whole(values.get('limit'), 'limit', 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  }
}

/**
 * Parse a record's tags query: `?type=` only.
 *
 * @throws TagsError `tags_invalid_query`
 * @example
 * parseRecordQuery(new URLSearchParams('type=topic')) // 'topic'
 */
export function parseRecordQuery(params: URLSearchParams): string | undefined {
  const type = typeParam(single(params, ['type']).get('type'))
  return type === null ? '' : type
}

/**
 * Refuse any query string (routes that take none).
 *
 * @throws TagsError `tags_invalid_query`
 * @example
 * parseNoQuery(new URLSearchParams(''))
 */
export function parseNoQuery(params: URLSearchParams): void {
  single(params, [])
}

function cursorParam(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (!/^[0-9]{1,7}\.[1-9][0-9]{0,14}$/.test(value))
    bad('cursor must be the next_cursor of a previous page')
  return value
}

function typeParam(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined
  if (value === '') return null
  if (!TYPE_NAME.test(value)) bad('type must be a lowercase word (letters, digits, _ and -)')
  return value
}

function single(params: URLSearchParams, allowed: readonly string[]): Map<string, string> {
  const values = new Map<string, string>()
  for (const [name, value] of params) {
    if (!allowed.includes(name))
      bad(
        allowed.length === 0
          ? 'this route takes no query parameters'
          : `unknown parameter (allowed: ${allowed.join(', ')})`,
      )
    if (values.has(name)) bad(`${name} may be given once`)
    values.set(name, value)
  }
  return values
}

function whole(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback
  if (!/^[0-9]{1,7}$/.test(value)) bad(`${name} must be a whole number from ${min} to ${max}`)
  const n = Number(value)
  if (n < min || n > max) bad(`${name} must be a whole number from ${min} to ${max}`)
  return n
}

function bad(message: string): never {
  throw new TagsError('tags_invalid_query', { message })
}

/**
 * `config/tags.ts`, validated once at boot.
 *
 * Unknown keys are refused (a typo such as `model` for `models` must not silently make nothing
 * taggable), and so is every value outside its documented shape: a wrong tags setup is a boot
 * error that names the setting, never a quiet hole.
 *
 * @module
 */
import { TagsError } from './errors.ts'
import {
  isInternalTable,
  MODEL_NAME,
  modelNameFor,
  pivotFor,
  TABLE_NAME,
  TAG_KEY,
  TAGS_TABLE,
  TYPE_NAME,
} from './names.ts'
import { KNOWN_SCRIPTS } from './slug.ts'

/** The config key (`config/tags.ts`). */
export const CONFIG_KEY = 'tags'

/** The default API path. Its last segment starts with `_` so it never meets a resource route. */
export const DEFAULT_PATH = '/api/_tags'

/** The default and the largest number of tags one record may carry. */
export const DEFAULT_MAX_TAGS = 50
export const MAX_MAX_TAGS = 500

/**
 * One taggable table, resolved.
 *
 * @example
 * const posts: TaggableSettings = { table: 'posts', model: 'Post', pivot: 'post_tag', foreignKey: 'post_id' }
 */
export interface TaggableSettings {
  readonly table: string
  /** The policy (model class) name for the table's records. */
  readonly model: string
  readonly pivot: string
  /** The pivot's key to the record. */
  readonly foreignKey: string
}

/**
 * The resolved settings.
 *
 * @example
 * resolveSettings({ models: { posts: {} } }).models.posts?.pivot // 'post_tag'
 */
export interface TagsSettings {
  readonly models: Readonly<Record<string, TaggableSettings>>
  /** Allowed tag types besides untyped tags; `null` allows any valid type name. */
  readonly types: readonly string[] | null
  /** Scripts slugs may use; `null` allows any single script (RFC §4). */
  readonly scripts: readonly string[] | null
  readonly maxTagsPerRecord: number
  readonly path: string
  /** Serve the HTTP API (default `true`). */
  readonly routes: boolean
}

const KNOWN_KEYS = ['models', 'types', 'scripts', 'maxTagsPerRecord', 'path', 'routes'] as const
const MODEL_KEYS = ['model', 'pivot', 'foreignKey'] as const

/**
 * Validate `config/tags.ts` (or nothing: every value has a default).
 *
 * @throws TagsError `tags_invalid_config`, naming the setting
 * @example
 * resolveSettings({ models: { posts: {}, invoices: { model: 'Invoice' } }, types: ['topic'] })
 */
export function resolveSettings(input: unknown): TagsSettings {
  const raw = input ?? {}
  if (!isPlainObject(raw)) throw setting('(root)', 'an object')
  for (const key of Object.keys(raw))
    if (!(KNOWN_KEYS as readonly string[]).includes(key))
      throw setting(key, `one of the known settings (${KNOWN_KEYS.join(', ')})`)
  return {
    models: models(raw['models']),
    types: names(raw['types'], 'types', TYPE_NAME, 100),
    scripts: scripts(raw['scripts']),
    maxTagsPerRecord: maxTags(raw['maxTagsPerRecord']),
    path: path(raw['path']),
    routes: bool(raw['routes'], 'routes', true),
  }
}

function models(raw: unknown): Readonly<Record<string, TaggableSettings>> {
  if (raw === undefined) return Object.freeze({})
  if (!isPlainObject(raw)) throw setting('models', 'an object of tables, such as { posts: {} }')
  const out: Record<string, TaggableSettings> = Object.create(null) as Record<
    string,
    TaggableSettings
  >
  const pivots = new Set<string>()
  for (const [table, value] of Object.entries(raw)) {
    const where = `models.${table.slice(0, 64)}`
    if (!TABLE_NAME.test(table)) throw setting(where, 'a table name (lowercase, digits, _)')
    if (table === TAGS_TABLE) throw setting(where, 'another table (tags can not be tagged)')
    if (isInternalTable(table))
      throw setting(where, 'an app table (framework and identity tables can not be tagged)')
    if (!isPlainObject(value)) throw setting(where, "an object, such as {} or { model: 'Post' }")
    for (const key of Object.keys(value))
      if (!(MODEL_KEYS as readonly string[]).includes(key))
        throw setting(`${where}.${key.slice(0, 64)}`, `one of ${MODEL_KEYS.join(', ')}`)
    const defaults = pivotFor(table)
    const model = optionalName(value['model'], `${where}.model`, MODEL_NAME, 'a PascalCase name')
    const pivot = optionalName(value['pivot'], `${where}.pivot`, TABLE_NAME, 'a table name')
    const foreignKey = optionalName(
      value['foreignKey'],
      `${where}.foreignKey`,
      TABLE_NAME,
      'a column name',
    )
    const resolved: TaggableSettings = Object.freeze({
      table,
      model: model ?? modelNameFor(table),
      pivot: pivot ?? defaults.pivot,
      foreignKey: foreignKey ?? defaults.foreignKey,
    })
    if (resolved.foreignKey === TAG_KEY)
      throw setting(`${where}.foreignKey`, 'a column other than tag_id')
    if (resolved.pivot === TAGS_TABLE || Object.hasOwn(raw, resolved.pivot))
      throw setting(`${where}.pivot`, 'a table of its own (not tags, not a taggable table)')
    if (pivots.has(resolved.pivot)) throw setting(`${where}.pivot`, 'a pivot no other table uses')
    pivots.add(resolved.pivot)
    out[table] = resolved
  }
  return Object.freeze(out)
}

function names(raw: unknown, name: string, pattern: RegExp, max: number): readonly string[] | null {
  if (raw === undefined || raw === null) return null
  if (
    !Array.isArray(raw) ||
    raw.length > max ||
    !raw.every((item) => typeof item === 'string' && pattern.test(item))
  )
    throw setting(name, `null, or a list of at most ${max} lowercase names`)
  return Object.freeze([...new Set(raw as string[])])
}

function scripts(raw: unknown): readonly string[] | null {
  if (raw === undefined || raw === null) return null
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    !raw.every((item) => typeof item === 'string' && KNOWN_SCRIPTS.includes(item))
  )
    throw setting('scripts', `null, or a non-empty list of: ${KNOWN_SCRIPTS.join(', ')}`)
  return Object.freeze([...new Set(raw as string[])])
}

function maxTags(raw: unknown): number {
  if (raw === undefined) return DEFAULT_MAX_TAGS
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > MAX_MAX_TAGS)
    throw setting('maxTagsPerRecord', `a whole number from 1 to ${MAX_MAX_TAGS}`)
  return raw
}

function path(raw: unknown): string {
  if (raw === undefined) return DEFAULT_PATH
  if (typeof raw !== 'string' || !/^(?:\/[A-Za-z0-9_-]{1,50}){1,5}$/.test(raw))
    throw setting('path', `a path such as ${DEFAULT_PATH} (segments of letters, digits, _ and -)`)
  if (!(raw.split('/').at(-1) ?? '').startsWith('_'))
    throw setting(
      'path',
      `a path whose last segment starts with _ (such as ${DEFAULT_PATH}), so it never shadows a resource route`,
    )
  return raw
}

function bool(raw: unknown, name: string, fallback: boolean): boolean {
  if (raw === undefined) return fallback
  if (typeof raw !== 'boolean') throw setting(name, 'true or false')
  return raw
}

function optionalName(
  raw: unknown,
  name: string,
  pattern: RegExp,
  what: string,
): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string' || !pattern.test(raw)) throw setting(name, what)
  return raw
}

function setting(name: string, expected: string): TagsError {
  return new TagsError('tags_invalid_config', {
    message: `config/tags.ts: ${name} must be ${expected}.`,
  })
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * `@strutvane/tags`: tenant-scoped, typed tags on any model for Strutvane apps, in the spirit of
 * spatie/laravel-tags. Most apps only need the provider (`@strutvane/tags/provider`, listed by the
 * installer), the taggable tables in `config/tags.ts` with their pivots (`node strut tags:pivot`),
 * and, in app code:
 *
 * ```ts
 * import { tags, withAnyTags } from '@strutvane/tags'
 * await tags().attach(post, ['Security'], { type: 'topic' })
 * const posts = await withAnyTags(Post.query(), ['security']).get()
 * ```
 *
 * The other exports are the building blocks, for custom setups and tests: settings, name and slug
 * rules, input checks, the service, the policy checks, the query parsers and the handlers.
 *
 * @module
 */
export { type PivotCommandOptions, pivotCommand } from './commands.ts'
export {
  ISSUE_MESSAGES,
  invalid,
  issue,
  isTagsError,
  MAX_ISSUES,
  PROBLEMS,
  TagsError,
  type TagsErrorCode,
  type TagsProblem,
} from './errors.ts'
export { createHandlers, type HandlerOptions, type TagsHandlers } from './http/handlers.ts'
export {
  type ListQuery,
  parseListQuery,
  parseNoQuery,
  parseRecordQuery,
} from './http/query.ts'
export {
  checkCreate,
  checkRefs,
  checkRefsBody,
  checkType,
  checkUpdate,
  MAX_ORDER,
  MAX_REFS,
  MIN_ORDER,
  type RefsBody,
  type TagChange,
  type TagFields,
  type TagRef,
} from './input.ts'
export {
  INTERNAL_TABLES,
  isInternalTable,
  MODEL_NAME,
  modelNameFor,
  pivotFor,
  RECORD_KEY,
  TABLE_NAME,
  TAG_ID,
  TAGS_TABLE,
  TYPE_NAME,
  tableSingular,
} from './names.ts'
export type { ModelClassLike, TaggableRow } from './orm.ts'
export { mayRecord, mayTag, policyGuard, TAG_TARGET, type TagAbility } from './policy.ts'
export {
  type TagConstraint,
  type TaggableQuery,
  type TagMatch,
  type TagQueryOptions,
  withAllTags,
  withAnyTags,
} from './query.ts'
export {
  DEFAULT_PAGE_SIZE,
  type LinkOptions,
  type LinkResult,
  type ListOptions,
  MAX_PAGE_SIZE,
  MAX_SCAN,
  OPEN_GUARD,
  type RecordRef,
  type TagDraft,
  type TagGuard,
  type TagPage,
  TagService,
  type TagView,
  viewOf,
} from './service.ts'
export {
  CONFIG_KEY,
  DEFAULT_MAX_TAGS,
  DEFAULT_PATH,
  MAX_MAX_TAGS,
  resolveSettings,
  type TaggableSettings,
  type TagsSettings,
} from './settings.ts'
export {
  checkSlug,
  KNOWN_SCRIPTS,
  MAX_NAME_LENGTH,
  MAX_SLUG_LENGTH,
  normalizeName,
  type SlugIssue,
  type SlugResult,
  scriptsOf,
  slugFor,
} from './slug.ts'
export { tags } from './tags.ts'
export { TagServiceToken } from './tokens.ts'

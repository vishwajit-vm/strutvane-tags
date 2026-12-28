/**
 * The tags package's error codes, issue messages and its error class.
 *
 * Every problem the tags API answers with (RFC 9457, RFC-0003) carries a stable, lowercase
 * `snake_case` `code` and a hint that says how to fix it; a validation problem carries every
 * issue at once. Titles, hints and issue messages come from the fixed catalogs below: they never
 * echo request input, SQL or stack traces (an issue's `params` hold limits and names of ours only).
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'

/**
 * The stable problem codes.
 *
 * @example
 * const code: TagsErrorCode = 'tags_not_found'
 */
export type TagsErrorCode =
  | 'tags_invalid_config'
  | 'tags_not_installed'
  | 'tags_not_taggable'
  | 'tags_invalid_query'
  | 'tags_validation_failed'
  | 'tags_unauthenticated'
  | 'tags_forbidden'
  | 'tags_tenant_required'
  | 'tags_not_found'
  | 'tags_duplicate'
  | 'tags_unavailable'

/** One catalog entry: the HTTP status, the title and how to fix it. */
export interface TagsProblem {
  readonly status: number
  readonly title: string
  readonly hint: string
}

/**
 * The problem catalog.
 *
 * @example
 * PROBLEMS.tags_not_found.status // 404
 */
export const PROBLEMS: Readonly<Record<TagsErrorCode, TagsProblem>> = Object.freeze({
  tags_invalid_config: {
    status: 500,
    title: 'Tags are misconfigured',
    hint: 'Fix the setting named in the message in config/tags.ts.',
  },
  tags_not_installed: {
    status: 500,
    title: 'Tags are not installed',
    hint: 'List TagsServiceProvider in bootstrap/providers.ts (node strut install:tags does it).',
  },
  tags_not_taggable: {
    status: 500,
    title: 'This model is not taggable',
    hint: 'List its table under models in config/tags.ts and run node strut tags:pivot <table>, then node strut migrate.',
  },
  tags_invalid_query: {
    status: 400,
    title: 'Invalid query parameter',
    hint: 'Use only the documented parameters (type, q, cursor, limit), each once, with the documented values; cursor is the next_cursor of the previous page.',
  },
  tags_validation_failed: {
    status: 422,
    title: 'The tags request is invalid',
    hint: 'Fix every issue listed in issues.',
  },
  tags_unauthenticated: {
    status: 401,
    title: 'Sign in to use tags',
    hint: 'Send the request as a signed-in user.',
  },
  tags_forbidden: {
    status: 403,
    title: 'Not allowed',
    hint: 'Ask for the permission in app/policies/tag.policy.ts, or update on the record under its own policy.',
  },
  tags_tenant_required: {
    status: 403,
    title: 'Tags are kept per team',
    hint: 'Send the request as a member of a team (tenant).',
  },
  tags_not_found: {
    status: 404,
    title: 'Not found',
    hint: 'It does not exist, or you may not view it.',
  },
  tags_duplicate: {
    status: 409,
    title: 'This tag already exists',
    hint: 'A tag with the same slug and type exists: use it, or choose another name.',
  },
  tags_unavailable: {
    status: 503,
    title: 'Tags are not available',
    hint: 'Run node strut migrate to create the tags and pivot tables; the app log (module tags) has the details.',
  },
})

/**
 * Issue codes and their messages (`:attribute` is the field's label, `:max` a limit of ours).
 *
 * @example
 * ISSUE_MESSAGES.too_long // 'The :attribute may have at most :max characters.'
 */
export const ISSUE_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  required: 'The :attribute is required.',
  invalid_type: 'The :attribute has the wrong type.',
  unknown_key: 'This field is not accepted.',
  empty: 'The :attribute is empty.',
  too_long: 'The :attribute may have at most :max characters.',
  invalid_characters: 'The :attribute contains invisible or control characters.',
  no_letters: 'The :attribute needs at least one letter or digit.',
  mixed_scripts: 'The :attribute mixes alphabets that look alike.',
  script_not_allowed: 'The :attribute uses an alphabet this app does not allow.',
  not_normalized: 'The :attribute must be lowercase words joined by single hyphens.',
  invalid_name: 'The :attribute must be a lowercase word (letters, digits, _ and -).',
  type_not_allowed: 'This type of tag is not allowed.',
  out_of_range: 'The :attribute must be a whole number from :min to :max.',
  too_many: 'At most :max items are accepted.',
  mixed_refs: 'Give either tag ids or tag names, not both.',
  unknown_tag: 'This tag does not exist.',
  wrong_type: 'This tag has another type.',
  too_many_tags: 'A record may carry at most :max tags.',
  nothing_to_change: 'Give at least one field to change.',
  invalid_cursor: 'The cursor must be the next_cursor of a previous page.',
})

/** The most issues one problem carries. */
export const MAX_ISSUES = 20

/**
 * One issue with its message from the catalog.
 *
 * @example
 * issue(['name'], 'too_long', { max: 100 }, 'name')
 */
export function issue(
  path: readonly (string | number)[],
  code: string,
  params: Readonly<Record<string, string | number>> = {},
  attribute = 'value',
): ValidationIssue {
  let message = ISSUE_MESSAGES[code] ?? 'The :attribute is invalid.'
  for (const [name, value] of Object.entries({ attribute, ...params }))
    message = message.replaceAll(`:${name}`, String(value))
  return {
    path: [...path],
    field: path.join('.'),
    code,
    ...(Object.keys(params).length === 0 ? {} : { params: { ...params } }),
    message,
  }
}

/**
 * An error the tags package raises on purpose: a code, a fixed message, a hint and, for
 * validation, the issues.
 *
 * @example
 * throw new TagsError('tags_validation_failed', { issues: [issue(['name'], 'required')] })
 */
export class TagsError extends Error {
  /** The stable, lowercase code. */
  readonly code: TagsErrorCode
  /** How to fix it. */
  readonly hint: string
  /** The HTTP status this error answers with. */
  readonly status: number
  /** For `tags_validation_failed`: every issue (at most {@link MAX_ISSUES}). */
  readonly issues: readonly ValidationIssue[]

  constructor(
    code: TagsErrorCode,
    options: {
      readonly message?: string
      readonly hint?: string
      readonly issues?: readonly ValidationIssue[]
    } = {},
  ) {
    const known = PROBLEMS[code]
    super(options.message ?? known.title)
    this.name = 'TagsError'
    this.code = code
    this.hint = options.hint ?? known.hint
    this.status = known.status
    this.issues = (options.issues ?? []).slice(0, MAX_ISSUES)
  }
}

/**
 * Is `value` a {@link TagsError}?
 *
 * @example
 * if (isTagsError(error)) return problemFrom(error)
 */
export function isTagsError(value: unknown): value is TagsError {
  return value instanceof TagsError
}

/**
 * A validation error for a list of issues.
 *
 * @example
 * throw invalid([issue(['tags'], 'too_many', { max: 50 })])
 */
export function invalid(issues: readonly ValidationIssue[]): TagsError {
  return new TagsError('tags_validation_failed', { issues })
}

/**
 * Did the ORM refuse a statement because no tenant is active? Checked by name and code: the
 * framework has two `TenantRequiredError` classes (still on 0.5.8; RFC §9 gap 9).
 *
 * @example
 * if (isTenantRequired(error)) return problem('tags_tenant_required')
 */
export function isTenantRequired(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { readonly code?: unknown }).code
  return error.name === 'TenantRequiredError' || code === 'tenant_required'
}

/**
 * Did the database refuse a duplicate (the ORM's `UniqueViolationError`, or a driver error on a
 * raw pivot insert)? Matched by name and code so both shapes count.
 *
 * @example
 * if (isUniqueViolation(error)) return reread()
 */
export function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { readonly code?: unknown }).code
  return (
    error.name === 'UniqueViolationError' ||
    code === 'unique_violation' ||
    code === '23505' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'ER_DUP_ENTRY'
  )
}

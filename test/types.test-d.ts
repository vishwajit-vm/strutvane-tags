/**
 * Type-level tests: misuse of the public API fails to compile.
 */
import { describe, expectTypeOf, it } from 'vitest'
import { TagsError, type TagsErrorCode } from '../src/errors.ts'
import type { TagRef } from '../src/input.ts'
import { type TaggableQuery, type TagMatch, withAnyTags } from '../src/query.ts'
import type { LinkOptions, TagView } from '../src/service.ts'
import type { TagsSettings } from '../src/settings.ts'
import type { SlugIssue } from '../src/slug.ts'

declare const query: TaggableQuery & { readonly marker: 'posts' }

describe('public types', () => {
  it('codes and issues are closed unions', () => {
    // @ts-expect-error: not an error code
    const bad = new TagsError('tags_whatever')
    expectTypeOf(bad.code).toEqualTypeOf<TagsErrorCode>()
    expectTypeOf<SlugIssue>().toEqualTypeOf<
      | 'empty'
      | 'too_long'
      | 'invalid_characters'
      | 'no_letters'
      | 'mixed_scripts'
      | 'script_not_allowed'
      | 'not_normalized'
    >()
  })

  it('query helpers keep the caller’s builder type and take names or ids', () => {
    expectTypeOf(withAnyTags(query, ['news'])).toEqualTypeOf<typeof query>()
    const matches: TagMatch[] = ['news', 3, { id: 4 }]
    expectTypeOf(matches).not.toBeAny()
    // @ts-expect-error: a tag is a name, an id or { id }
    const wrong: TagMatch = { slug: 'news' }
    expectTypeOf(wrong).not.toBeAny()
    // @ts-expect-error: the first argument must be a query with whereHas
    withAnyTags({}, ['news'])
  })

  it('options and results are typed and read-only', () => {
    const options: LinkOptions = { type: null }
    expectTypeOf(options).toMatchTypeOf<LinkOptions>()
    // @ts-expect-error: type is a string or null
    const badType: LinkOptions = { type: 5 }
    expectTypeOf(badType).not.toBeAny()
    const view = {} as TagView
    // @ts-expect-error: readonly
    view.slug = 'x'
    const settings = {} as TagsSettings
    // @ts-expect-error: readonly
    settings.maxTagsPerRecord = 1
    const ref = {} as TagRef
    if (ref.kind === 'name') expectTypeOf(ref.slug).toEqualTypeOf<string>()
    // @ts-expect-error: an id reference has no slug
    if (ref.kind === 'id') expectTypeOf(ref.slug).toEqualTypeOf<string>()
  })
})

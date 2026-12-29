/**
 * Unit tests: the settings, the name rules, the input checks (fuzzed for crashes and pollution),
 * the policy checks, the query parsers and the error helpers.
 */
import type { AuthUser, PolicyRegistry, PolicyTarget } from '@strutvane/framework'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  invalid,
  issue,
  isTagsError,
  isTenantRequired,
  isUniqueViolation,
  PROBLEMS,
  TagsError,
} from '../src/errors.ts'
import { parseListQuery, parseNoQuery, parseRecordQuery } from '../src/http/query.ts'
import { problemFrom } from '../src/http/respond.ts'
import {
  checkCreate,
  checkRefs,
  checkRefsBody,
  checkType,
  checkUpdate,
  MAX_REFS,
} from '../src/input.ts'
import { modelNameFor, pivotFor, tableSingular } from '../src/names.ts'
import { mayRecord, mayTag, policyGuard } from '../src/policy.ts'
import { viewOf } from '../src/service.ts'
import { resolveSettings, type TagsSettings } from '../src/settings.ts'

const settings: TagsSettings = resolveSettings({ models: { posts: {} } })

function problems(work: () => unknown): string {
  try {
    work()
  } catch (error) {
    if (error instanceof TagsError)
      return error.issues.length === 0
        ? `${error.code}: ${error.message}`
        : error.issues.map((i) => `${i.field}=${i.code}`).join(',')
    throw error
  }
  return 'ok'
}

describe('names', () => {
  it.each([
    ['posts', 'post', 'post_tag', 'post_id', 'Post'],
    ['categories', 'category', 'category_tag', 'category_id', 'Category'],
    ['addresses', 'address', 'address_tag', 'address_id', 'Address'],
    ['zebras', 'zebra', 'tag_zebra', 'zebra_id', 'Zebra'],
    ['order_lines', 'order_line', 'order_line_tag', 'order_line_id', 'OrderLine'],
    ['staff', 'staff', 'staff_tag', 'staff_id', 'Staff'],
  ])('%s', (table, single, pivot, key, model) => {
    expect(tableSingular(table)).toBe(single)
    expect(pivotFor(table)).toEqual({ pivot, foreignKey: key })
    expect(modelNameFor(table)).toBe(model)
  })
})

describe('settings', () => {
  it('fills defaults', () => {
    expect(resolveSettings(undefined)).toEqual({
      models: {},
      types: null,
      scripts: null,
      maxTagsPerRecord: 50,
      path: '/api/_tags',
      routes: true,
    })
    expect(
      resolveSettings({
        models: { deals: { model: 'Opportunity', pivot: 'deal_labels', foreignKey: 'deal_ref' } },
        types: ['topic', 'topic', 'colour'],
        scripts: ['Latin'],
        maxTagsPerRecord: 5,
        path: '/api/v2/_labels',
        routes: false,
      }),
    ).toEqual({
      models: {
        deals: {
          table: 'deals',
          model: 'Opportunity',
          pivot: 'deal_labels',
          foreignKey: 'deal_ref',
        },
      },
      types: ['topic', 'colour'],
      scripts: ['Latin'],
      maxTagsPerRecord: 5,
      path: '/api/v2/_labels',
      routes: false,
    })
  })

  it.each([
    [[], '(root)'],
    [{ model: {} }, 'model must be one of the known settings'],
    [{ models: [] }, 'models must be an object'],
    [{ models: { Posts: {} } }, 'models.Posts must be a table name'],
    [{ models: { tags: {} } }, 'models.tags must be another table'],
    [{ models: { posts: true } }, 'models.posts must be an object'],
    [{ models: { posts: { pivot_table: 'x' } } }, 'models.posts.pivot_table must be one of'],
    [{ models: { posts: { model: 'post' } } }, 'models.posts.model must be a PascalCase name'],
    [{ models: { posts: { pivot: 'x y' } } }, 'models.posts.pivot must be a table name'],
    [{ models: { posts: { pivot: 'tags' } } }, 'models.posts.pivot must be a table of its own'],
    [{ models: { posts: {}, post_tag: {} } }, 'models.posts.pivot must be a table of its own'],
    [
      { models: { posts: { pivot: 'p' }, deals: { pivot: 'p' } } },
      'models.deals.pivot must be a pivot no other table uses',
    ],
    [
      { models: { posts: { foreignKey: 'tag_id' } } },
      'models.posts.foreignKey must be a column other than tag_id',
    ],
    [{ models: { posts: { foreignKey: 'Bad' } } }, 'models.posts.foreignKey must be a column name'],
    [{ types: ['Topic'] }, 'types must be null, or a list'],
    [{ types: 'topic' }, 'types must be null, or a list'],
    [{ scripts: ['Klingon'] }, 'scripts must be null, or a non-empty list'],
    [{ scripts: [] }, 'scripts must be null, or a non-empty list'],
    [{ maxTagsPerRecord: 0 }, 'maxTagsPerRecord must be a whole number'],
    [{ maxTagsPerRecord: 501 }, 'maxTagsPerRecord must be a whole number'],
    [{ path: '/api/tags' }, 'last segment starts with _'],
    [{ path: '/api/_tags/' }, 'path must be a path'],
    [{ path: '//x/_t' }, 'path must be a path'],
    [{ routes: 'yes' }, 'routes must be true or false'],
  ])('refuses %j', (raw, message) => {
    expect(problems(() => resolveSettings(raw))).toContain(message)
  })
})

describe('input checks', () => {
  it('builds a new tag from exactly the documented fields', () => {
    expect(checkCreate({ name: ' News ', type: 'topic', order: 2 }, settings)).toEqual({
      name: 'News',
      slug: 'news',
      type: 'topic',
      order: 2,
    })
    expect(checkCreate({ name: 'X', type: null }, settings)).toEqual({
      name: 'X',
      slug: 'x',
      type: '',
      order: 0,
    })
    expect(problems(() => checkCreate({}, settings))).toBe('name=required')
    expect(problems(() => checkCreate(null, settings))).toBe('=invalid_type')
    expect(problems(() => checkCreate([], settings))).toBe('=invalid_type')
    expect(
      problems(() => checkCreate({ name: 5, type: 'A', order: 1.5, slug: 7, extra: 1 }, settings)),
    ).toBe(
      'slug=unknown_key,extra=unknown_key,name=invalid_type,type=invalid_name,order=out_of_range',
    )
    // A key that isn't identifier-like is reported without its text.
    expect(problems(() => checkCreate({ name: 'x', 'a"<b>': 1 }, settings))).toBe('=unknown_key')
    expect(problems(() => checkCreate({ name: 'x', order: 1_000_001 }, settings))).toBe(
      'order=out_of_range',
    )
    const typed = resolveSettings({ types: ['topic'], scripts: ['Latin'] })
    expect(problems(() => checkCreate({ name: 'x', type: 'colour' }, typed))).toBe(
      'type=type_not_allowed',
    )
    expect(problems(() => checkCreate({ name: 'Работа' }, typed))).toBe('name=script_not_allowed')
  })

  it('checks a change, which needs at least one field and never the type', () => {
    expect(checkUpdate({ name: 'New name' }, settings)).toEqual({
      name: 'New name',
      slug: 'new-name',
    })
    expect(problems(() => checkUpdate({ name: 'New name', slug: 'kept' }, settings))).toBe(
      'slug=unknown_key',
    )
    // Every name rule applies on a rename too.
    expect(problems(() => checkUpdate({ name: 'pаypal' }, settings))).toBe('name=mixed_scripts')
    expect(checkUpdate({ order: 0 }, settings)).toEqual({ order: 0 })
    expect(problems(() => checkUpdate({}, settings))).toBe('=nothing_to_change')
    expect(problems(() => checkUpdate({ type: 'x' }, settings))).toBe('type=unknown_key')
    expect(problems(() => checkUpdate('x', settings))).toBe('=invalid_type')
  })

  it('checks references and their body', () => {
    expect(checkRefs([3, 3, { id: 4 }], settings)).toEqual([
      { kind: 'id', id: 3, index: 0 },
      { kind: 'id', id: 4, index: 2 },
    ])
    expect(checkRefs(['News', 'news', 'Sécurité'], settings)).toEqual([
      { kind: 'name', name: 'News', slug: 'news', index: 0 },
      { kind: 'name', name: 'Sécurité', slug: 'securite', index: 2 },
    ])
    expect(checkRefsBody({ tags: [], type: null }, settings)).toEqual({ refs: [], type: '' })
    expect(problems(() => checkRefsBody({}, settings))).toBe('tags=required')
    expect(problems(() => checkRefsBody({ tags: 'x' }, settings))).toBe('tags=invalid_type')
    expect(problems(() => checkRefsBody({ tags: [1.5, true, {}, '', 'a‮'] }, settings))).toBe(
      'tags.0=invalid_type,tags.1=invalid_type,tags.2=invalid_type,tags.3=empty,tags.4=invalid_characters',
    )
    expect(problems(() => checkRefs(new Array(MAX_REFS + 1).fill('a'), settings))).toBe(
      'tags=too_many',
    )
    expect(checkType(undefined, settings)).toBeUndefined()
    expect(checkType('', settings)).toBe('')
    expect(checkType(null, settings)).toBe('')
  })

  it('never throws anything but a TagsError, and never pollutes a prototype (fuzzed)', async () => {
    await fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 4 }), fc.jsonValue({ maxDepth: 3 }), (a, b) => {
        for (const raw of [a, { tags: a, type: b }, { name: a, slug: b, order: a }])
          for (const check of [checkCreate, checkUpdate, checkRefsBody, checkRefs])
            try {
              check(raw, settings)
            } catch (error) {
              expect(isTagsError(error)).toBe(true)
            }
        expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
      }),
      { numRuns: 500 },
    )
    const polluting = JSON.parse('{"__proto__":{"polluted":1},"name":"x"}') as unknown
    expect(problems(() => checkCreate(polluting, settings))).toBe('__proto__=unknown_key')
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })
})

describe('query parsers', () => {
  const p = (text: string) => new URLSearchParams(text)
  it('parses the documented parameters and refuses the rest', () => {
    expect(parseListQuery(p(''))).toEqual({
      type: undefined,
      search: undefined,
      cursor: undefined,
      limit: 25,
    })
    expect(parseListQuery(p('type=&q=se&cursor=0.12&limit=100'))).toEqual({
      type: null,
      search: 'se',
      cursor: '0.12',
      limit: 100,
    })
    for (const cursor of ['1', '0.0', 'a.1', '0.1234567890123456', '12345678.1'])
      expect(problems(() => parseListQuery(p(`cursor=${cursor}`)))).toContain('cursor must be')
    expect(parseRecordQuery(p('type='))).toBe('')
    expect(parseRecordQuery(p('type=topic'))).toBe('topic')
    expect(parseRecordQuery(p(''))).toBeUndefined()
    expect(problems(() => parseNoQuery(p('a=1')))).toContain('takes no query parameters')
    expect(problems(() => parseListQuery(p('limit=1e2')))).toContain('limit must be')
  })

  it('names in its hint exactly the parameters the list parser accepts', () => {
    // The hint is what a client reads after a 400: it must name the real paging parameter.
    const hint = PROBLEMS.tags_invalid_query.hint
    expect(/\(([^)]*)\)/.exec(hint)?.[1]).toBe('type, q, cursor, limit')
    expect(problems(() => parseListQuery(p('page=2')))).toContain(
      'unknown parameter (allowed: type, q, cursor, limit)',
    )
  })

  it('never throws anything but tags_invalid_query (fuzzed)', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.constantFrom('type', 'q', 'cursor', 'limit', 'x'),
            fc.string({ maxLength: 20 }),
          ),
          {
            maxLength: 5,
          },
        ),
        (pairs) => {
          const params = new URLSearchParams(pairs)
          for (const parse of [parseListQuery, parseRecordQuery])
            try {
              parse(params)
            } catch (error) {
              expect(error instanceof TagsError && error.code === 'tags_invalid_query').toBe(true)
            }
        },
      ),
      { numRuns: 500 },
    )
  })
})

describe('policy checks', () => {
  const tag = viewOf({ id: 1, type: '', name: 'n', slug: 'n', sort_order: 0 })
  const user = { id: '1' } as AuthUser
  const registry = (answer: (target: PolicyTarget, ability: string) => unknown): PolicyRegistry =>
    ({
      allows: async (target: PolicyTarget, ability: string) => answer(target, ability),
    }) as unknown as PolicyRegistry

  it('allows only a literal true, and denies on errors', async () => {
    expect(
      await mayTag(
        registry(() => true),
        'view',
        user,
        tag,
      ),
    ).toBe(true)
    expect(
      await mayTag(
        registry(() => 'yes'),
        'view',
        user,
        tag,
      ),
    ).toBe(false)
    expect(
      await mayTag(
        registry(() => 1),
        'create',
        user,
      ),
    ).toBe(false)
    expect(
      await mayTag(
        registry(() => {
          throw new Error('boom')
        }),
        'viewAny',
        null,
      ),
    ).toBe(false)
    expect(
      await mayRecord(
        registry((t) => t.name === 'Post'),
        'Post',
        'update',
        user,
        {},
      ),
    ).toBe(true)
    expect(
      await mayRecord(
        registry(() => {
          throw new Error('boom')
        }),
        'Post',
        'view',
        user,
        {},
      ),
    ).toBe(false)
  })

  it('asks each tag once per request', async () => {
    let asked = 0
    const guard = policyGuard(
      registry((_, ability) => {
        asked++
        return ability === 'view'
      }),
      user,
    )
    expect(await guard.visible(tag)).toBe(true)
    expect(await guard.visible(tag)).toBe(true)
    expect(await guard.mayCreate({ type: null, name: 'n', slug: 'n' })).toBe(false)
    expect(await guard.mayCreate({ type: null, name: 'N', slug: 'n' })).toBe(false)
    expect(asked).toBe(2)
  })
})

describe('errors', () => {
  it('formats issues from the catalog and recognises framework errors by name and code', () => {
    expect(issue(['tags', 1], 'too_many', { max: 5 })).toEqual({
      path: ['tags', 1],
      field: 'tags.1',
      code: 'too_many',
      params: { max: 5 },
      message: 'At most 5 items are accepted.',
    })
    expect(issue([], 'whatever').message).toBe('The value is invalid.')
    const many = invalid(Array.from({ length: 30 }, () => issue([], 'empty')))
    expect(many.issues).toHaveLength(20)
    expect(isTenantRequired(Object.assign(new Error('x'), { code: 'tenant_required' }))).toBe(true)
    expect(isTenantRequired('x')).toBe(false)
    for (const code of ['23505', 'SQLITE_CONSTRAINT_UNIQUE', 'ER_DUP_ENTRY', 'unique_violation'])
      expect(isUniqueViolation(Object.assign(new Error('x'), { code }))).toBe(true)
    expect(isUniqueViolation(new Error('x'))).toBe(false)
    expect(isUniqueViolation(null)).toBe(false)
  })

  it('renders a problem with every issue and field errors, never echoing input', async () => {
    const res = problemFrom(invalid([issue(['name'], 'too_long', { max: 100 }, 'name')]))
    expect(res.status).toBe(422)
    expect(res.headers.get('content-type')).toBe('application/problem+json')
    expect(await res.json()).toMatchObject({
      code: 'tags_validation_failed',
      fieldErrors: { name: ['The name may have at most 100 characters.'] },
    })
  })
})

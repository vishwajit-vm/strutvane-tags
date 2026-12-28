/**
 * The query helpers (`withAnyTags`, `withAllTags`) through the app's own relation, on both
 * engines and under tenancy, plus their input checks.
 */
import { describe, expect, it } from 'vitest'
import { TagsError } from '../src/errors.ts'
import { type TaggableQuery, withAllTags, withAnyTags } from '../src/query.ts'
import { Post, TENANT_A, TENANT_B, type TestQuery, tagsApp } from './helpers/app.ts'

const q = (): TestQuery & TaggableQuery => Post.query() as TestQuery & TaggableQuery

async function titles(query: TestQuery): Promise<string[]> {
  return (await query.orderBy('id', 'asc').get()).map((row) => String(row['title']))
}

for (const engine of ['sqlite', 'pglite'] as const)
  describe(`query helpers (${engine})`, () => {
    it('finds records with any or all of the tags, by name, slug or id, within a type', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service) => {
        const one = await Post.forceCreate({ title: 'one' })
        const two = await Post.forceCreate({ title: 'two' })
        await Post.forceCreate({ title: 'none' })
        const { tags } = await service.attach(one, ['Security', 'News'], { type: 'topic' })
        await service.attach(two, ['security'], { type: 'topic' })
        await service.attach(two, ['News'])
        expect(await titles(withAnyTags(q(), ['security']))).toEqual(['one', 'two'])
        expect(await titles(withAnyTags(q(), ['NEWS', 'missing'], { type: 'topic' }))).toEqual([
          'one',
        ])
        expect(await titles(withAnyTags(q(), ['news'], { type: null }))).toEqual(['two'])
        expect(await titles(withAllTags(q(), ['Security', 'news']))).toEqual(['one', 'two'])
        expect(await titles(withAllTags(q(), ['Security', 'news'], { type: 'topic' }))).toEqual([
          'one',
        ])
        const ids = tags.map((tag) => tag.id)
        expect(await titles(withAllTags(q(), ids))).toEqual(['one'])
        expect(await titles(withAnyTags(q(), [{ id: ids[1] ?? 0 }]))).toEqual(['one'])
        expect(await titles(withAnyTags(q(), []))).toEqual([])
        expect(await titles(withAllTags(q(), []))).toEqual(['one', 'two', 'none'])
      })
    })

    it('stays inside the tenant', async () => {
      const fx = await tagsApp({ engine, tenancy: true })
      for (const tenant of [TENANT_A, TENANT_B])
        await fx.as(tenant, async (service) => {
          await service.attach(await Post.forceCreate({ title: tenant }), ['shared'])
        })
      expect(await fx.as(TENANT_A, () => titles(withAnyTags(q(), ['shared'])))).toEqual([TENANT_A])
    })
  })

describe('query helper input', () => {
  const failing = (work: () => unknown): string => {
    try {
      work()
    } catch (error) {
      if (error instanceof TagsError)
        return error.issues.map((i) => `${i.field}=${i.code}`).join(',')
      throw error
    }
    return 'ok'
  }
  const fake = (): TaggableQuery => ({ whereHas: () => undefined })

  it('refuses malformed input before any SQL', () => {
    expect(failing(() => withAnyTags(fake(), ['a', 1]))).toBe('tags=mixed_refs')
    expect(failing(() => withAnyTags(fake(), ['!!']))).toBe('tags.0=invalid_type')
    expect(failing(() => withAnyTags(fake(), [0]))).toBe('tags.0=invalid_type')
    expect(failing(() => withAnyTags(fake(), [null as unknown as string]))).toBe(
      'tags.0=invalid_type',
    )
    expect(failing(() => withAnyTags(fake(), ['x'.repeat(2000)]))).toBe('tags.0=invalid_type')
    expect(
      failing(() =>
        withAnyTags(
          fake(),
          Array.from({ length: 51 }, () => 'a'),
        ),
      ),
    ).toBe('tags=too_many')
    expect(failing(() => withAnyTags(fake(), ['a'], { type: 'Bad' }))).toBe('type=invalid_name')
    expect(failing(() => withAnyTags(fake(), ['a'], { relation: 'x; drop' }))).toBe(
      'relation=invalid_name',
    )
    expect(failing(() => withAllTags(fake(), ['a', 'A', 'a'], { type: '' }))).toBe('ok')
  })

  it('adds one EXISTS per distinct tag for withAllTags', () => {
    const calls: string[] = []
    const recorder: TaggableQuery = {
      whereHas(name, constrain) {
        const parts: string[] = []
        constrain({
          where: (column, value) => parts.push(`${column}=${String(value)}`),
          whereIn: (column, values) => parts.push(`${column} in ${values.join('|')}`),
        })
        calls.push(`${name}: ${parts.join(' & ')}`)
      },
    }
    withAllTags(recorder, ['Release Notes', 'release-notes', 'b'], {
      type: 'topic',
      relation: 'labels',
    })
    expect(calls).toEqual([
      'labels: slug in release-notes & type=topic',
      'labels: slug in b & type=topic',
    ])
  })
})

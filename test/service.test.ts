/**
 * The tag service against real engines (SQLite and PGlite), with and without tenancy: tags,
 * find-or-create, attach / detach / sync, the per-record cap, races, and the cascade rules.
 */
import { describe, expect, it } from 'vitest'
import { TagsError } from '../src/errors.ts'
import type { TagGuard, TagService } from '../src/service.ts'
import { Post, Project, TENANT_A, TENANT_B, tagsApp } from './helpers/app.ts'

const ENGINES = ['sqlite', 'pglite'] as const

async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error) {
    if (error instanceof TagsError)
      return error.issues.length === 0
        ? error.code
        : `${error.code}:${error.issues.map((i) => `${i.field}=${i.code}`).join(',')}`
    throw error
  }
  return 'ok'
}

const names = (list: readonly { readonly slug: string }[]): string[] => list.map((t) => t.slug)

for (const engine of ENGINES)
  describe(`tag service (${engine})`, () => {
    it('creates, finds, lists, renames, reorders and deletes tags', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service) => {
        const news = await service.create({ name: '  Release   Notes ', type: 'topic' })
        expect(news).toMatchObject({
          name: 'Release Notes',
          slug: 'release-notes',
          type: 'topic',
          order: 0,
        })
        const plain = await service.create({ name: 'Release notes' })
        expect(plain.type).toBeNull()
        expect(await code(service.create({ name: 'RELEASE notes', type: 'topic' }))).toBe(
          'tags_duplicate',
        )
        expect(await code(service.create({ name: 'x', slug: 'release-notes' }))).toBe(
          'tags_validation_failed:slug=unknown_key',
        )
        expect(await service.find(news.id)).toEqual(news)
        expect(await service.find(999)).toBeUndefined()
        await service.create({ name: 'Security', type: 'topic', order: 5 })
        await service.create({ name: 'Second', type: 'topic', order: 1 })
        const page = await service.list({ type: 'topic' })
        expect(names(page.data)).toEqual(['release-notes', 'second', 'security'])
        expect(page.nextCursor).toBeNull()
        expect(names((await service.list({ type: null })).data)).toEqual(['release-notes'])
        expect(names((await service.list({ search: 'Se' })).data)).toEqual(['second', 'security'])
        const first = await service.list({ limit: 2 })
        expect(first.nextCursor).toBe(`0.${plain.id}`)
        const second = await service.list({ limit: 2, cursor: first.nextCursor ?? '' })
        expect(names(second.data)).toEqual(['second', 'security'])
        expect(second.nextCursor).toBeNull()
        const renamed = await service.update(news.id, { name: 'Changelog' })
        expect(renamed).toMatchObject({ name: 'Changelog', slug: 'changelog' })
        expect(await service.update(news.id, { order: 9 })).toMatchObject({
          order: 9,
          slug: 'changelog',
        })
        expect(await code(service.update(news.id, { name: 'SECURITY' }))).toBe('tags_duplicate')
        expect(await code(service.update(news.id, { slug: 'x' }))).toBe(
          'tags_validation_failed:slug=unknown_key',
        )
        expect(await code(service.update(12345, { order: 1 }))).toBe('tags_not_found')
        expect(await service.delete(news.id)).toBe(true)
        expect(await service.delete(news.id)).toBe(false)
        expect(await code(service.list({ limit: 0 }))).toBe(
          'tags_validation_failed:limit=out_of_range',
        )
        expect(await code(service.list({ cursor: 'x' }))).toBe(
          'tags_validation_failed:cursor=invalid_cursor',
        )
        expect(await code(service.list({ search: '!!' }))).toBe(
          'tags_validation_failed:search=no_letters',
        )
      })
    })

    it('attaches by name (creating), by id, and is idempotent', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service) => {
        const post = await Post.forceCreate({ title: 'p' })
        const first = await service.attach(post, ['Security', 'News'], { type: 'topic' })
        expect(first.attached).toBe(2)
        expect(names(first.tags)).toEqual(['security', 'news'])
        const again = await service.attach(post, ['security', 'NEWS'], { type: 'topic' })
        expect(again.attached).toBe(0)
        const security = first.tags[0]
        if (security === undefined) throw new Error('missing')
        expect(
          (await service.attach({ table: 'posts', id: Number(post['id']) }, [security.id]))
            .attached,
        ).toBe(0)
        expect(names(await service.of(post))).toEqual(['security', 'news'])
        expect(names(await service.of(post, { type: 'topic' }))).toEqual(['security', 'news'])
        expect(await service.of(post, { type: null })).toEqual([])
        // Untyped names are a different tag from the typed ones.
        await service.attach(post, ['Security'])
        expect((await service.of(post)).map((t) => t.type)).toEqual(['topic', 'topic', null])
        expect((await service.findOrCreate(['security'], { type: 'topic' }))[0]?.id).toBe(
          security.id,
        )
      })
    })

    it('detaches (one, by name, all of a type, all) and syncs within a type', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service) => {
        const post = await Post.forceCreate({ title: 'p' })
        await service.attach(post, ['a', 'b', 'c'], { type: 'topic' })
        await service.attach(post, ['red', 'blue'], { type: 'colour' })
        expect((await service.detach(post, ['a'], { type: 'topic' })).detached).toBe(1)
        expect(await code(service.detach(post, ['zzz'], { type: 'topic' }))).toBe(
          'tags_validation_failed:tags.0=unknown_tag',
        )
        expect((await service.detach(post, undefined, { type: 'colour' })).detached).toBe(2)
        expect(names(await service.of(post))).toEqual(['b', 'c'])
        await service.attach(post, ['red'], { type: 'colour' })
        const synced = await service.sync(post, ['c', 'd'], { type: 'topic' })
        expect(synced).toMatchObject({ attached: 1, detached: 1 })
        expect(names(synced.tags).sort()).toEqual(['c', 'd', 'red'])
        const all = await service.sync(post, [])
        expect(all.detached).toBe(3)
        expect(await service.of(post)).toEqual([])
        await service.attach(post, ['x'])
        expect((await service.detach(post)).detached).toBe(1)
      })
    })

    it('refuses ids of another type when a type is given, unknown ids, and mixed refs', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service) => {
        const post = await Post.forceCreate({ title: 'p' })
        const red = await service.create({ name: 'Red', type: 'colour' })
        expect(await code(service.attach(post, [red.id], { type: 'topic' }))).toBe(
          'tags_validation_failed:tags.0=wrong_type',
        )
        expect(await code(service.attach(post, [red.id, 4242]))).toBe(
          'tags_validation_failed:tags.1=unknown_tag',
        )
        expect(await code(service.attach(post, [red.id, 'Blue']))).toBe(
          'tags_validation_failed:tags=mixed_refs',
        )
        expect(await code(service.attach(post, [{ id: red.id }]))).toBe('ok')
        expect(await code(service.attach({ table: 'posts', id: 999 }, ['x']))).toBe(
          'tags_not_found',
        )
        expect(await code(service.attach({ table: 'users', id: 1 }, ['x']))).toBe(
          'tags_not_taggable',
        )
        expect(await code(service.attach({}, ['x']))).toBe('tags_not_taggable')
        expect(await code(service.attach(post, 'x'))).toBe(
          'tags_validation_failed:tags=invalid_type',
        )
        expect(await code(service.attach(post, ['x'], { type: 'Bad Type' }))).toBe(
          'tags_validation_failed:type=invalid_name',
        )
      })
    })

    it('rolls back created tags when the per-record cap refuses the change', async () => {
      const fx = await tagsApp({ engine, settings: { models: { posts: {} }, maxTagsPerRecord: 3 } })
      await fx.as(undefined, async (service) => {
        const post = await Post.forceCreate({ title: 'p' })
        await service.attach(post, ['a', 'b'])
        expect(await code(service.attach(post, ['c', 'd']))).toBe(
          'tags_validation_failed:tags=too_many_tags',
        )
        expect(names((await service.list()).data)).toEqual(['a', 'b'])
        expect((await service.attach(post, ['c'])).attached).toBe(1)
        // A sync that removes as many as it adds stays within the cap.
        expect((await service.sync(post, ['d', 'e', 'f'])).attached).toBe(3)
      })
    })

    it('keeps tags it may not see when syncing or detaching through a guard', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service: TagService) => {
        const post = await Post.forceCreate({ title: 'p' })
        await service.attach(post, ['hidden'], { type: 'secret' })
        await service.attach(post, ['shown'])
        const guard: TagGuard = {
          visible: async (tag) => tag.type !== 'secret',
          mayCreate: async () => false,
        }
        expect(names(await service.of(post, { guard }))).toEqual(['shown'])
        const synced = await service.sync(post, [], { guard })
        expect(synced).toMatchObject({ detached: 1, attached: 0, tags: [] })
        expect(names(await service.of(post))).toEqual(['hidden'])
        expect(await code(service.attach(post, ['new'], { guard }))).toBe('tags_forbidden')
        const hidden = (await service.of(post))[0]
        if (hidden === undefined) throw new Error('missing')
        expect(await code(service.attach(post, [hidden.id], { guard }))).toBe(
          'tags_validation_failed:tags.0=unknown_tag',
        )
        expect((await service.detach(post, undefined, { guard })).detached).toBe(0)
      })
    })

    it('tags UUID-keyed records, and cascades on hard deletes of records and tags', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service) => {
        const project = await Project.forceCreate({
          id: '01937e2a-0000-7000-8000-0000000000aa',
          name: 'x',
        })
        await service.attach(project, ['alpha'])
        expect(
          names(
            await service.of({ table: 'projects', id: '01937E2A-0000-7000-8000-0000000000AA' }),
          ),
        ).toEqual(['alpha'])
        expect(await service.record('projects', '42')).toBeUndefined()
        const post = await Post.forceCreate({ title: 'p' })
        const { tags } = await service.attach(post, ['a', 'b'])
        await post.delete()
        expect(await code(service.of(post))).toBe('tags_not_found')
        await post.restore()
        expect(names(await service.of(post))).toEqual(['a', 'b'])
        const a = tags[0]
        if (a === undefined) throw new Error('missing')
        await service.delete(a.id)
        expect(names(await service.of(post))).toEqual(['b'])
        await post.forceDelete()
      })
      expect(
        await fx.raw((await import('@strutvane/framework/database')).sql`SELECT * FROM post_tag`),
      ).toEqual([])
    })

    it('settles concurrent creates of one tag on the unique index', async () => {
      const fx = await tagsApp({ engine })
      await fx.as(undefined, async (service) => {
        const posts = await Promise.all([1, 2, 3].map((n) => Post.forceCreate({ title: `p${n}` })))
        const results = await Promise.allSettled(
          posts.map((post) => service.attach(post, ['Race'])),
        )
        expect(results.every((r) => r.status === 'fulfilled')).toBe(true)
        expect(names((await service.list()).data)).toEqual(['race'])
        const created = await Promise.allSettled([
          service.create({ name: 'Twin' }),
          service.create({ name: 'twin' }),
        ])
        expect(created.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      })
    })

    it('keeps tenants apart (tenancy)', async () => {
      const fx = await tagsApp({ engine, tenancy: true })
      const tagB = await fx.as(TENANT_B, (service) => service.create({ name: 'Shared name' }))
      await fx.as(TENANT_A, async (service) => {
        const post = await Post.forceCreate({ title: 'a' })
        // Same name, own tenant: a different tag.
        const own = await service.create({ name: 'Shared name' })
        expect(own.id).not.toBe(tagB.id)
        expect(await service.find(tagB.id)).toBeUndefined()
        expect(await code(service.attach(post, [tagB.id]))).toBe(
          'tags_validation_failed:tags.0=unknown_tag',
        )
        expect(await code(service.update(tagB.id, { name: 'pwned' }))).toBe('tags_not_found')
        expect(await service.delete(tagB.id)).toBe(false)
        expect(names((await service.list()).data)).toEqual(['shared-name'])
        await service.attach(post, ['Shared name'])
        expect((await service.of(post))[0]?.id).toBe(own.id)
      })
      const postA = await fx.as(TENANT_A, () => Post.query().orderBy('id', 'asc').get())
      const first = postA[0]
      if (first === undefined) throw new Error('missing')
      await fx.as(TENANT_B, async (service) => {
        expect(await code(service.of({ table: 'posts', id: Number(first['id']) }))).toBe(
          'tags_not_found',
        )
        expect((await service.find(tagB.id))?.name).toBe('Shared name')
      })
      await expect(fx.as(undefined, (service) => service.list())).rejects.toThrow()
    })

    it('tags a global table per tenant (tenancy)', async () => {
      const fx = await tagsApp({ engine, tenancy: true })
      const country = await fx.as(undefined, async () => {
        const { Country } = await import('./helpers/app.ts')
        return Country.forceCreate({ name: 'Iceland' })
      })
      await fx.as(TENANT_A, (service) => service.attach(country, ['visited']))
      await fx.as(TENANT_B, (service) => service.attach(country, ['wishlist']))
      expect(names(await fx.as(TENANT_A, (service) => service.of(country)))).toEqual(['visited'])
      expect(names(await fx.as(TENANT_B, (service) => service.of(country)))).toEqual(['wishlist'])
    })
  })

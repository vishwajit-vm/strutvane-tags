/**
 * Regression tests for the security review of 0.1 (the whole class each time): nothing a caller may
 * not view changes what it is told (list pages and cursors, names on attach, creates), `create`
 * sees the would-be tag, the app's own model class is honoured once registered, framework tables
 * are refused, and a request without a team is answered alike on every route.
 */
import { sql } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import type { ModelClassLike } from '../src/orm.ts'
import { TagServiceToken } from '../src/tokens.ts'
import { actor, Post, type TagsApp, TENANT_A, tagPolicy, tagsApp } from './helpers/app.ts'

const OWNER = actor('1')
const EDITOR = actor('1', ['editor'])

function issues(body: Record<string, unknown>): string[] {
  return ((body['issues'] ?? []) as { field: string; code: string }[]).map(
    (i) => `${i.field}=${i.code}`,
  )
}

/** Every page of the list as the reader sees it: its slugs, and whether a next page was offered. */
async function walk(fx: TagsApp, who = OWNER, query = 'limit=1'): Promise<[string[], boolean][]> {
  const pages: [string[], boolean][] = []
  let cursor: string | null = null
  for (let i = 0; i < 20; i++) {
    const res = await fx.json(
      'GET',
      `/api/_tags?${query}${cursor === null ? '' : `&cursor=${cursor}`}`,
      { actor: who },
    )
    const data = (res.body['data'] as { slug: string }[]).map((t) => t.slug)
    cursor = (res.body['meta'] as { next_cursor: string | null }).next_cursor
    pages.push([data, cursor !== null])
    if (cursor === null) break
  }
  return pages
}

describe('the tag list says nothing about tags the reader may not view', () => {
  it('pages and cursors are the same with or without hidden tags around and between', async () => {
    const plain = await tagsApp()
    const mixed = await tagsApp()
    await plain.as(undefined, async (service) => {
      for (const name of ['Alpha', 'Beta', 'Gamma']) await service.create({ name, type: 'topic' })
    })
    await mixed.as(undefined, async (service) => {
      await service.create({ name: 'Hidden first', type: 'secret' })
      await service.create({ name: 'Alpha', type: 'topic' })
      for (const name of ['H1', 'H2', 'H3']) await service.create({ name, type: 'secret' })
      await service.create({ name: 'Beta', type: 'topic' })
      await service.create({ name: 'Gamma', type: 'topic' })
      for (const name of ['H4', 'H5']) await service.create({ name, type: 'secret' })
    })
    const expected = [
      [['alpha'], true],
      [['beta'], true],
      [['gamma'], false],
    ]
    expect(await walk(plain)).toEqual(expected)
    expect(await walk(mixed)).toEqual(expected)
    expect(await walk(mixed, OWNER, 'limit=2&q=h')).toEqual([[[], false]])
    expect(await walk(mixed, OWNER, 'limit=5&type=secret')).toEqual([[[], false]])
    expect((await walk(mixed, actor('9', ['admin']), 'limit=100'))[0]?.[0]).toHaveLength(9)
  })
})

describe('the scan budget', () => {
  it('never puts a hidden row in a cursor; a longer hidden run ends the list for that reader', async () => {
    const fx = await tagsApp()
    await fx.as(undefined, (service) => service.create({ name: 'Before', type: 'topic' }))
    await fx.raw(
      sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1001) INSERT INTO tags (type, name, slug, sort_order) SELECT 'secret', 'h' || i, 'h' || i, 0 FROM n`,
    )
    await fx.as(undefined, (service) => service.create({ name: 'After', type: 'topic' }))
    const first = await fx.json('GET', '/api/_tags?limit=5', { actor: OWNER })
    expect((first.body['data'] as { slug: string }[]).map((t) => t.slug)).toEqual(['before'])
    const cursor = (first.body['meta'] as { next_cursor: string | null }).next_cursor
    const before = (first.body['data'] as { id: number }[])[0]?.id
    expect(cursor).toBe(`0.${before}`)
    const second = await fx.json('GET', `/api/_tags?limit=5&cursor=${cursor}`, { actor: OWNER })
    expect(second.body['data']).toEqual([])
    expect(second.body['meta']).toEqual({ limit: 5, next_cursor: null })
    // The tags are still reachable through a narrower list.
    const narrow = await fx.json('GET', '/api/_tags?type=topic', { actor: OWNER })
    expect((narrow.body['data'] as { slug: string }[]).map((t) => t.slug)).toEqual([
      'before',
      'after',
    ])
  })
})

describe('names of hidden tags are answered like missing ones', () => {
  it('without create: the same 403 for a hidden and a missing name', async () => {
    const fx = await tagsApp()
    const post = await fx.as(undefined, async (service) => {
      await service.create({ name: 'Board only', type: 'secret' })
      return Number((await Post.forceCreate({ title: 'p', owner_id: '1' }))['id'])
    })
    for (const name of ['Board only', 'Never made']) {
      const res = await fx.json('POST', `/api/_tags/posts/${post}/attach`, {
        actor: OWNER,
        body: { tags: [name], type: 'secret' },
      })
      expect([name, res.status, res.body['code']]).toEqual([name, 403, 'tags_forbidden'])
    }
  })

  it('with create but without view: the same issue, and nothing is kept', async () => {
    const fx = await tagsApp()
    const post = await fx.as(undefined, async (service) => {
      await service.create({ name: 'Board only', type: 'secret' })
      return Number((await Post.forceCreate({ title: 'p', owner_id: '1' }))['id'])
    })
    for (const name of ['Board only', 'Never made']) {
      const res = await fx.json('POST', `/api/_tags/posts/${post}/attach`, {
        actor: EDITOR,
        body: { tags: [name], type: 'secret' },
      })
      expect([name, res.status, issues(res.body)]).toEqual([name, 422, ['tags.0=unknown_tag']])
      const created = await fx.json('POST', '/api/_tags', {
        actor: EDITOR,
        body: { name, type: 'secret' },
      })
      expect([name, created.status, created.body['code']]).toEqual([name, 403, 'tags_forbidden'])
    }
    expect((await fx.raw(sql`SELECT slug FROM tags`)).map((row) => row['slug'])).toEqual([
      'board-only',
    ])
    expect(await fx.raw(sql`SELECT * FROM post_tag`)).toEqual([])
  })
})

describe('create sees the would-be tag', () => {
  it('lets a policy limit which types a user creates', async () => {
    const fx = await tagsApp({
      policies: {
        Post: (await import('./helpers/app.ts')).postPolicy,
        Tag: {
          ...tagPolicy,
          create: (_user: unknown, tag: { type: string | null }) => tag.type !== 'priority',
        },
      } as never,
    })
    const post = await fx.as(undefined, async () =>
      Number((await Post.forceCreate({ title: 'p', owner_id: '1' }))['id']),
    )
    expect(
      (
        await fx.json('POST', '/api/_tags', {
          actor: OWNER,
          body: { name: 'Urgent', type: 'priority' },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await fx.json('POST', '/api/_tags', {
          actor: OWNER,
          body: { name: 'Urgent', type: 'topic' },
        })
      ).status,
    ).toBe(201)
    const attach = await fx.json('POST', `/api/_tags/posts/${post}/attach`, {
      actor: OWNER,
      body: { tags: ['High'], type: 'priority' },
    })
    expect(attach.status).toBe(403)
  })
})

describe('the app’s own model class', () => {
  it('is honoured for record lookups once registered (its global scopes apply)', async () => {
    const fx = await tagsApp()
    const archived = await fx.as(undefined, async (service) => {
      const row = await Post.forceCreate({ title: 'archived', owner_id: '1' })
      await service.attach({ table: 'posts', id: Number(row['id']) }, ['old'])
      return Number(row['id'])
    })
    // Unregistered: a plain model over the table, so the policy alone decides.
    expect((await fx.json('GET', `/api/_tags/posts/${archived}`, { actor: OWNER })).status).toBe(
      200,
    )
    fx.app.make(TagServiceToken).register(Post as unknown as ModelClassLike)
    expect((await fx.json('GET', `/api/_tags/posts/${archived}`, { actor: OWNER })).status).toBe(
      404,
    )
    expect(
      (await fx.json('PUT', `/api/_tags/posts/${archived}`, { actor: OWNER, body: { tags: [] } }))
        .status,
    ).toBe(404)
    expect(() =>
      fx.app.make(TagServiceToken).register({ table: 'invoices', prototype: {} }),
    ).toThrow()
    expect(() => fx.app.make(TagServiceToken).register({ table: 'posts', prototype: {} })).toThrow(
      /needs a model class/,
    )
  })
})

describe('framework and identity tables', () => {
  it('can not be made taggable', async () => {
    await expect(tagsApp({ settings: { models: { users: {} } } })).rejects.toThrow(
      /models\.users must be an app table/,
    )
    await expect(tagsApp({ settings: { models: { team_members: {} } } })).rejects.toThrow(
      /must be an app table/,
    )
  })
})

describe('without a team', () => {
  it('every route answers 403 tags_tenant_required, taggable table or not', async () => {
    const fx = await tagsApp({ tenancy: true })
    const noTeam = actor('9', ['admin'])
    for (const path of [
      '/api/_tags',
      '/api/_tags/1',
      '/api/_tags/posts/1',
      '/api/_tags/users/1',
      '/api/_tags/nope/1',
    ]) {
      const res = await fx.json('GET', path, { actor: noTeam })
      expect([path, res.status, res.body['code']]).toEqual([path, 403, 'tags_tenant_required'])
    }
    expect(
      (await fx.json('GET', '/api/_tags', { actor: actor('9', ['admin'], TENANT_A) })).status,
    ).toBe(200)
  })
})

describe('ids out of range', () => {
  it('are the same 404 as any missing tag, without a warning', async () => {
    const fx = await tagsApp()
    for (const id of ['999999999999999', '9999999999999999', '99999999999999999999'])
      expect((await fx.json('GET', `/api/_tags/${id}`, { actor: OWNER })).status).toBe(404)
    expect(fx.logger.messages('warn')).toEqual([])
  })
})

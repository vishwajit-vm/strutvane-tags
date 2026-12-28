/**
 * The JSON API through a real booted Application: authorization (deny by default, the same 404
 * for everything hidden), validation, tenancy, and attack-style requests (mass assignment,
 * prototype pollution, oversized input, confusable names, cross-tenant ids).
 */
import { describe, expect, it } from 'vitest'
import { actor, Post, type TagsApp, TENANT_A, TENANT_B, tagsApp } from './helpers/app.ts'

const OWNER = actor('1')
const OTHER = actor('2')
const EDITOR = actor('1', ['editor'])
const ADMIN = actor('9', ['admin'])
const READONLY = actor('1', ['readonly'])

interface TagJson {
  readonly id: number
  readonly slug: string
  readonly type: string | null
  readonly name: string
}

function data(body: Record<string, unknown>): TagJson[] {
  return body['data'] as TagJson[]
}

function issues(body: Record<string, unknown>): string[] {
  return (body['issues'] as { field: string; code: string }[]).map((i) => `${i.field}=${i.code}`)
}

async function seed(
  fx: TagsApp,
  tenant?: string,
): Promise<{ post: number; secret: number; topic: number }> {
  return fx.as(tenant, async (service) => {
    const post = await Post.forceCreate({ title: 'mine', owner_id: '1' })
    const secret = await service.create({ name: 'Board only', type: 'secret' })
    const topic = await service.create({ name: 'Security', type: 'topic' })
    await service.attach(post, [secret.id, topic.id])
    return { post: Number(post['id']), secret: secret.id, topic: topic.id }
  })
}

describe('tags API: authorization', () => {
  it('answers 401 to guests on every route', async () => {
    const fx = await tagsApp()
    for (const [method, path] of [
      ['GET', '/api/_tags'],
      ['POST', '/api/_tags'],
      ['GET', '/api/_tags/1'],
      ['PATCH', '/api/_tags/1'],
      ['DELETE', '/api/_tags/1'],
      ['GET', '/api/_tags/posts/1'],
      ['PUT', '/api/_tags/posts/1'],
      ['POST', '/api/_tags/posts/1/attach'],
      ['POST', '/api/_tags/posts/1/detach'],
    ] as const) {
      const res = await fx.json(
        method,
        path,
        method === 'GET' || method === 'DELETE' ? {} : { body: { tags: [] } },
      )
      expect([method, path, res.status, res.body['code']]).toEqual([
        method,
        path,
        401,
        'tags_unauthenticated',
      ])
    }
  })

  it('denies everything without policies (deny by default)', async () => {
    const fx = await tagsApp({ policies: {} })
    const { post, topic } = await seed(fx)
    expect((await fx.json('GET', '/api/_tags', { actor: ADMIN })).status).toBe(403)
    expect(
      (await fx.json('POST', '/api/_tags', { actor: ADMIN, body: { name: 'x' } })).status,
    ).toBe(403)
    expect((await fx.json('GET', `/api/_tags/${topic}`, { actor: ADMIN })).status).toBe(404)
    expect((await fx.json('GET', `/api/_tags/posts/${post}`, { actor: ADMIN })).status).toBe(404)
    expect(
      (await fx.json('PUT', `/api/_tags/posts/${post}`, { actor: ADMIN, body: { tags: [] } }))
        .status,
    ).toBe(404)
  })

  it('lists the tags a reader may view, with paging and filters', async () => {
    const fx = await tagsApp()
    await seed(fx)
    const list = await fx.call('GET', '/api/_tags', { actor: OWNER })
    expect(list.headers.get('cache-control')).toBe('no-store')
    const body = (await list.json()) as Record<string, unknown>
    expect(data(body).map((t) => t.slug)).toEqual(['security'])
    expect(body['meta']).toEqual({ limit: 25, next_cursor: null })
    expect(data((await fx.json('GET', '/api/_tags', { actor: ADMIN })).body)).toHaveLength(2)
    expect(
      data((await fx.json('GET', '/api/_tags?type=topic&q=SEC', { actor: OWNER })).body),
    ).toHaveLength(1)
    expect(data((await fx.json('GET', '/api/_tags?type=', { actor: ADMIN })).body)).toHaveLength(0)
    for (const query of [
      'x=1',
      'type=a&type=b',
      'limit=0',
      'limit=101',
      'page=2',
      'cursor=-1',
      'cursor=1.0',
      'type=Bad',
      'q=!!',
      `q=${'a'.repeat(101)}`,
    ]) {
      const res = await fx.json('GET', `/api/_tags?${query}`, { actor: OWNER })
      expect([query, res.status, res.body['code']]).toEqual([query, 400, 'tags_invalid_query'])
    }
  })

  it('creates tags for those the policy lets create', async () => {
    const fx = await tagsApp()
    expect(
      (await fx.json('POST', '/api/_tags', { actor: OWNER, body: { name: 'x' } })).status,
    ).toBe(403)
    const created = await fx.json('POST', '/api/_tags', {
      actor: EDITOR,
      body: { name: 'Release notes', type: 'topic', order: 3 },
    })
    expect(created.status).toBe(201)
    expect(created.body['data']).toMatchObject({
      name: 'Release notes',
      slug: 'release-notes',
      type: 'topic',
      order: 3,
    })
    const dup = await fx.json('POST', '/api/_tags', {
      actor: EDITOR,
      body: { name: 'RELEASE  notes', type: 'topic' },
    })
    expect([dup.status, dup.body['code']]).toEqual([409, 'tags_duplicate'])
  })

  it('shows, renames and deletes a tag per the policy, hiding what the reader may not view', async () => {
    const fx = await tagsApp()
    const { post, secret, topic } = await seed(fx)
    expect(
      (await fx.json('GET', `/api/_tags/${topic}`, { actor: OWNER })).body['data'],
    ).toMatchObject({ slug: 'security' })
    for (const path of [
      `/api/_tags/${secret}`,
      '/api/_tags/99999',
      '/api/_tags/abc',
      '/api/_tags/0',
    ]) {
      const res = await fx.json('GET', path, { actor: OWNER })
      expect([path, res.status, res.body['code']]).toEqual([path, 404, 'tags_not_found'])
    }
    expect(
      (await fx.json('PATCH', `/api/_tags/${secret}`, { actor: OWNER, body: { name: 'x' } }))
        .status,
    ).toBe(404)
    expect(
      (await fx.json('PATCH', `/api/_tags/${topic}`, { actor: EDITOR, body: { name: 'x' } }))
        .status,
    ).toBe(403)
    const renamed = await fx.json('PATCH', `/api/_tags/${topic}`, {
      actor: ADMIN,
      body: { name: 'Sécurité' },
    })
    expect(renamed.body['data']).toMatchObject({ name: 'Sécurité', slug: 'securite' })
    const empty = await fx.json('PATCH', `/api/_tags/${topic}`, { actor: ADMIN, body: {} })
    expect(issues(empty.body)).toEqual(['=nothing_to_change'])
    expect((await fx.json('DELETE', `/api/_tags/${topic}`, { actor: EDITOR })).status).toBe(403)
    const deleted = await fx.call('DELETE', `/api/_tags/${topic}`, { actor: ADMIN })
    expect(deleted.status).toBe(204)
    expect(
      data((await fx.json('GET', `/api/_tags/posts/${post}`, { actor: ADMIN })).body).map(
        (t) => t.slug,
      ),
    ).toEqual(['board-only'])
  })
})

describe('tags API: record tags', () => {
  it('reads a record’s tags with view on the record, without tags the reader may not view', async () => {
    const fx = await tagsApp()
    const { post } = await seed(fx)
    expect(
      data((await fx.json('GET', `/api/_tags/posts/${post}`, { actor: OWNER })).body).map(
        (t) => t.slug,
      ),
    ).toEqual(['security'])
    expect(
      data((await fx.json('GET', `/api/_tags/posts/${post}?type=secret`, { actor: ADMIN })).body),
    ).toHaveLength(1)
    expect((await fx.json('GET', `/api/_tags/posts/${post}?x=1`, { actor: ADMIN })).status).toBe(
      400,
    )
  })

  it('answers the same 404 for every record it won’t show', async () => {
    const fx = await tagsApp()
    const { post } = await seed(fx)
    const trashed = await fx.as(undefined, async () => {
      const row = await Post.forceCreate({ title: 'gone', owner_id: '1' })
      await row.delete()
      return Number(row['id'])
    })
    for (const [who, path] of [
      [OTHER, `/api/_tags/posts/${post}`],
      [OWNER, '/api/_tags/posts/99999'],
      [OWNER, `/api/_tags/posts/${trashed}`],
      [OWNER, `/api/_tags/users/${post}`],
      [OWNER, `/api/_tags/tags/${post}`],
      [OWNER, `/api/_tags/Posts/${post}`],
      [OWNER, '/api/_tags/posts/1;DROP'],
      [OWNER, '/api/_tags/posts/01937e2a-0000-7000-8000-00000000000a'],
      [OWNER, '/api/_tags/projects/42'],
    ] as const) {
      const res = await fx.json('GET', path, { actor: who })
      expect([path, res.status, res.body['code']]).toEqual([path, 404, 'tags_not_found'])
    }
  })

  it('changes a record’s tags with update on it, creating names only with create on Tag', async () => {
    const fx = await tagsApp()
    const { post, topic } = await seed(fx)
    const path = `/api/_tags/posts/${post}`
    expect((await fx.json('PUT', path, { actor: OTHER, body: { tags: [] } })).status).toBe(404)
    const readonly = await fx.json('POST', `${path}/attach`, {
      actor: READONLY,
      body: { tags: [topic] },
    })
    expect([readonly.status, readonly.body['code']]).toEqual([403, 'tags_forbidden'])
    const noCreate = await fx.json('POST', `${path}/attach`, {
      actor: OWNER,
      body: { tags: ['Brand new'] },
    })
    expect([noCreate.status, noCreate.body['code']]).toEqual([403, 'tags_forbidden'])
    const created = await fx.json('POST', `${path}/attach`, {
      actor: EDITOR,
      body: { tags: ['Brand new', 'Security'], type: 'topic' },
    })
    expect(created.status).toBe(200)
    expect(created.body['meta']).toEqual({ attached: 1, detached: 0 })
    expect(data(created.body).map((t) => t.slug)).toEqual(['security', 'brand-new'])
    const detached = await fx.json('POST', `${path}/detach`, {
      actor: OWNER,
      body: { tags: [topic] },
    })
    expect(detached.body['meta']).toEqual({ attached: 0, detached: 1 })
    // A sync from someone who can't see the secret tag leaves it in place.
    const synced = await fx.json('PUT', path, { actor: OWNER, body: { tags: [] } })
    expect(synced.body['meta']).toEqual({ attached: 0, detached: 1 })
    expect(data((await fx.json('GET', path, { actor: ADMIN })).body).map((t) => t.slug)).toEqual([
      'board-only',
    ])
  })

  it('reports every problem in a body at once, as the same issue for hidden and missing tags', async () => {
    const fx = await tagsApp()
    const { post, secret } = await seed(fx)
    const res = await fx.json('PUT', `/api/_tags/posts/${post}`, {
      actor: OWNER,
      body: { tags: [secret, 424242, -1, 'x', null] },
    })
    expect(res.status).toBe(422)
    expect(res.body['code']).toBe('tags_validation_failed')
    expect(issues(res.body)).toEqual([
      'tags.2=invalid_type',
      'tags.4=invalid_type',
      'tags=mixed_refs',
    ])
    const unknown = await fx.json('PUT', `/api/_tags/posts/${post}`, {
      actor: OWNER,
      body: { tags: [secret, 424242] },
    })
    expect(issues(unknown.body)).toEqual(['tags.0=unknown_tag', 'tags.1=unknown_tag'])
    expect(unknown.body['fieldErrors']).toEqual({
      'tags.0': ['This tag does not exist.'],
      'tags.1': ['This tag does not exist.'],
    })
  })

  it('applies the allowed types and the per-record cap', async () => {
    const fx = await tagsApp({
      settings: { models: { posts: {} }, types: ['topic'], maxTagsPerRecord: 2 },
    })
    const post = await fx.as(undefined, async () =>
      Number((await Post.forceCreate({ title: 'p', owner_id: '1' }))['id']),
    )
    const path = `/api/_tags/posts/${post}/attach`
    expect(
      issues(
        (await fx.json('POST', path, { actor: EDITOR, body: { tags: ['a'], type: 'colour' } }))
          .body,
      ),
    ).toEqual(['type=type_not_allowed'])
    expect(
      issues(
        (await fx.json('POST', path, { actor: EDITOR, body: { tags: ['a', 'b', 'c'] } })).body,
      ),
    ).toEqual(['tags=too_many_tags'])
    expect(
      (await fx.json('POST', path, { actor: EDITOR, body: { tags: ['a', 'b'] } })).status,
    ).toBe(200)
  })
})

describe('tags API: attack-style', () => {
  it('refuses mass assignment and unknown keys', async () => {
    const fx = await tagsApp()
    const res = await fx.json('POST', '/api/_tags', {
      actor: EDITOR,
      body: { name: 'x', tenant_id: TENANT_B, id: 7, sort_order: 1, created_at: 'now' },
    })
    expect(res.status).toBe(422)
    expect(issues(res.body)).toEqual([
      'tenant_id=unknown_key',
      'id=unknown_key',
      'sort_order=unknown_key',
      'created_at=unknown_key',
    ])
    const { post } = await seed(fx)
    const attach = await fx.json('POST', `/api/_tags/posts/${post}/attach`, {
      actor: EDITOR,
      body: { tags: ['x'], slug: 'y', post_id: 1 },
    })
    expect(issues(attach.body)).toEqual(['slug=unknown_key', 'post_id=unknown_key'])
  })

  it('never lets a body reach a prototype', async () => {
    const fx = await tagsApp()
    for (const raw of [
      '{"name":"x","__proto__":{"polluted":true}}',
      '{"name":"x","constructor":{"prototype":{"polluted":true}}}',
      '{"tags":["x"],"__proto__":{"isAdmin":true}}',
    ]) {
      const res = await fx.call('POST', '/api/_tags', { actor: EDITOR, raw })
      expect([400, 422]).toContain(res.status)
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(({} as Record<string, unknown>)['isAdmin']).toBeUndefined()
  })

  it('bounds names, lists and bodies', async () => {
    const fx = await tagsApp()
    const { post } = await seed(fx)
    expect(
      issues(
        (await fx.json('POST', '/api/_tags', { actor: EDITOR, body: { name: 'a'.repeat(101) } }))
          .body,
      ),
    ).toEqual(['name=too_long'])
    expect(
      issues(
        (await fx.json('POST', '/api/_tags', { actor: EDITOR, body: { name: 'ﷺ'.repeat(9) } }))
          .body,
      ),
    ).toEqual(['name=too_long'])
    expect(
      issues(
        (
          await fx.json('POST', '/api/_tags', {
            actor: EDITOR,
            body: { name: 'x'.repeat(100_000) },
          })
        ).body,
      ),
    ).toEqual(['name=too_long'])
    const many = await fx.json('PUT', `/api/_tags/posts/${post}`, {
      actor: OWNER,
      body: { tags: Array.from({ length: 51 }, (_, i) => i + 1) },
    })
    expect(issues(many.body)).toEqual(['tags=too_many'])
    expect(
      (
        await fx.call('POST', '/api/_tags', {
          actor: EDITOR,
          raw: 'name=x',
          headers: { 'content-type': 'text/plain' },
        })
      ).status,
    ).toBe(415)
    expect(
      (
        await fx.call('POST', '/api/_tags', {
          actor: EDITOR,
          raw: `{"name":"${'x'.repeat(2_000_000)}"}`,
        })
      ).status,
    ).toBe(413)
  })

  it('folds or refuses confusable names', async () => {
    const fx = await tagsApp()
    await fx.json('POST', '/api/_tags', { actor: EDITOR, body: { name: 'PayPal' } })
    const cases: [string, number, string][] = [
      ['pаypal', 422, 'name=mixed_scripts'], // Cyrillic а
      ['ＰａｙＰａｌ', 409, 'tags_duplicate'], // full-width
      ['Pay​pal', 422, 'name=invalid_characters'], // zero-width space
      ['pay‮pal', 422, 'name=invalid_characters'], // right-to-left override
      ['PáyPal', 409, 'tags_duplicate'], // a combining accent on a Latin letter folds
      ['💳', 422, 'name=no_letters'],
    ]
    for (const [name, status, expected] of cases) {
      const res = await fx.json('POST', '/api/_tags', { actor: EDITOR, body: { name } })
      const got = status === 422 ? issues(res.body).join(',') : String(res.body['code'])
      expect([name, res.status, got]).toEqual([name, status, expected])
    }
    // Slugs are never sent: a name and its slug can't disagree.
    const slug = await fx.json('POST', '/api/_tags', {
      actor: EDITOR,
      body: { name: 'Approved', slug: 'rejected' },
    })
    expect(issues(slug.body)).toEqual(['slug=unknown_key'])
    const sql = await fx.json('POST', '/api/_tags', {
      actor: EDITOR,
      body: { name: "x'); DROP TABLE tags; --" },
    })
    expect(sql.body['data']).toMatchObject({ slug: 'x-drop-table-tags' })
  })

  it('answers 503 (and logs codes only) when the tables are missing', async () => {
    const fx = await tagsApp({ tables: false })
    const res = await fx.json('GET', '/api/_tags', { actor: OWNER })
    expect([res.status, res.body['code']]).toEqual([503, 'tags_unavailable'])
    expect(fx.logger.messages('warn')).toContain('tags: a request failed')
    expect(fx.logger.messages('warn')).toContain('tags: the tags table is not in the schema')
    expect(JSON.stringify(fx.logger.entries)).not.toContain('SELECT')
  })
})

describe('tags API: tenancy (attack-style)', () => {
  for (const engine of ['sqlite', 'pglite'] as const)
    it(`keeps every route inside the caller’s tenant (${engine})`, async () => {
      const fx = await tagsApp({ engine, tenancy: true })
      const a = await seed(fx, TENANT_A)
      const b = await seed(fx, TENANT_B)
      const ownerA = actor('1', ['editor'], TENANT_A)
      const adminA = actor('9', ['admin'], TENANT_A)
      expect(
        data((await fx.json('GET', '/api/_tags', { actor: adminA })).body)
          .map((t) => t.id)
          .sort(),
      ).toEqual([a.secret, a.topic].sort())
      for (const [method, path, body] of [
        ['GET', `/api/_tags/${b.topic}`, undefined],
        ['PATCH', `/api/_tags/${b.topic}`, { name: 'pwned' }],
        ['DELETE', `/api/_tags/${b.topic}`, undefined],
        ['GET', `/api/_tags/posts/${b.post}`, undefined],
        ['PUT', `/api/_tags/posts/${b.post}`, { tags: [] }],
        ['POST', `/api/_tags/posts/${b.post}/attach`, { tags: [a.topic] }],
      ] as const) {
        const res = await fx.json(method, path, { actor: adminA, body })
        expect([method, path, res.status]).toEqual([method, path, 404])
      }
      const foreign = await fx.json('POST', `/api/_tags/posts/${a.post}/attach`, {
        actor: ownerA,
        body: { tags: [b.topic] },
      })
      expect(issues(foreign.body)).toEqual(['tags.0=unknown_tag'])
      const noTenant = await fx.json('GET', '/api/_tags', { actor: actor('9', ['admin']) })
      expect([noTenant.status, noTenant.body['code']]).toEqual([403, 'tags_tenant_required'])
      // B's tags and links are untouched.
      const adminB = actor('9', ['admin'], TENANT_B)
      expect(
        data((await fx.json('GET', `/api/_tags/posts/${b.post}`, { actor: adminB })).body),
      ).toHaveLength(2)
    })
})

/**
 * Row-level security on PostgreSQL (PGlite) as a non-owner runtime role (ADR-0007 rule 4), and the
 * composite foreign keys on both engines: even SQL that forgets the tenant, or names the other
 * one, sees and links nothing outside the transaction's tenant.
 */
import { runWithoutTenant, sql, unsafeRaw } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { actor, Post, TENANT_A, TENANT_B, tagsApp } from './helpers/app.ts'

describe('row-level security (PGlite, runtime role)', () => {
  it('tags and reads per tenant under RLS', async () => {
    const fx = await tagsApp({ engine: 'pglite', tenancy: true, runtimeRole: true })
    const who = await fx.connection.run(sql`SELECT current_user AS u`)
    expect(who.rows[0]?.['u']).toBe('app_runtime')
    for (const tenant of [TENANT_A, TENANT_B])
      await fx.as(tenant, async (service) => {
        const post = await Post.forceCreate({ title: tenant, owner_id: '1' })
        await service.attach(post, [`tag of ${tenant.slice(-1)}`])
      })
    const list = await fx.json('GET', '/api/_tags', { actor: actor('1', [], TENANT_A) })
    expect(list.status).toBe(200)
    expect(JSON.stringify(list.body)).toContain('tag-of-a')
    expect(JSON.stringify(list.body)).not.toContain('tag-of-b')
  })

  it('hides every row from SQL that names no tenant, and refuses writes into another tenant', async () => {
    const fx = await tagsApp({ engine: 'pglite', tenancy: true, runtimeRole: true })
    const ids = await fx.as(TENANT_A, async (service) => {
      const post = await Post.forceCreate({ title: 'a' })
      const { tags } = await service.attach(post, ['x'])
      return { post: Number(post['id']), tag: tags[0]?.id }
    })
    const count = async (table: string, tenantId?: string): Promise<number> => {
      const result = await fx.app.run(() =>
        runWithoutTenant('attack test', () =>
          fx.connection.run(
            unsafeRaw('attack test', sql`SELECT COUNT(*) AS n FROM ${sql.id(table)}`),
            tenantId === undefined ? {} : { tenantId },
          ),
        ),
      )
      return Number(result.rows[0]?.['n'])
    }
    for (const table of ['tags', 'post_tag']) {
      // RLS would show the runtime role no rows without a tenant, so framework 0.8 refuses the
      // statement instead of answering 0 (framework#188).
      await expect(count(table)).rejects.toMatchObject({ code: 'tenant_bypass_blocked_by_rls' })
      expect(await count(table, TENANT_A)).toBe(1)
      expect(await count(table, TENANT_B)).toBe(0)
    }
    const forge = (statement: ReturnType<typeof sql>) =>
      fx.app.run(() =>
        runWithoutTenant('attack test', () =>
          fx.connection.run(unsafeRaw('attack test', statement), { tenantId: TENANT_B }),
        ),
      )
    await expect(
      forge(
        sql`INSERT INTO tags (tenant_id, type, name, slug, sort_order) VALUES (${TENANT_A}, '', 'f', 'f', 0)`,
      ),
    ).rejects.toThrow()
    await expect(
      forge(
        sql`INSERT INTO post_tag (tenant_id, post_id, tag_id) VALUES (${TENANT_A}, ${ids.post}, ${ids.tag})`,
      ),
    ).rejects.toThrow()
    await expect(forge(sql`UPDATE tags SET name = 'pwned'`)).resolves.toMatchObject({
      rowsAffected: 0,
    })
  })
})

describe('composite tenant foreign keys (every engine)', () => {
  for (const engine of ['sqlite', 'pglite'] as const)
    it(`refuse a link from one tenant’s record to another tenant’s tag, even in raw SQL (${engine})`, async () => {
      const fx = await tagsApp({ engine, tenancy: true })
      const tagB = await fx.as(TENANT_B, (service) => service.create({ name: 'B' }))
      const postA = await fx.as(TENANT_A, async () =>
        Number((await Post.forceCreate({ title: 'a' }))['id']),
      )
      for (const tenant of [TENANT_A, TENANT_B])
        await expect(
          fx.raw(
            sql`INSERT INTO post_tag (tenant_id, post_id, tag_id) VALUES (${tenant}, ${postA}, ${tagB.id})`,
          ),
        ).rejects.toThrow()
      expect(await fx.raw(sql`SELECT * FROM post_tag`)).toEqual([])
    })
})

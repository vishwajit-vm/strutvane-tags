/**
 * The provider in a real booted Application (settings at boot, warnings for missing tables,
 * routes off, a custom path, `tags()`), and the `tags:pivot` command against the app's schema.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TagsError } from '../src/errors.ts'
import { TagService } from '../src/service.ts'
import { tags } from '../src/tags.ts'
import { TagServiceToken } from '../src/tokens.ts'
import { actor, type TagsApp, tagsApp } from './helpers/app.ts'

type Command = {
  run(ctx: unknown): Promise<{ data: { written: boolean; file: string } }>
}

function pivotOf(fx: TagsApp): {
  run: (
    table: unknown,
    flags?: Record<string, unknown>,
  ) => Promise<{ data: { written: boolean; file: string } }>
  lines: string[]
} {
  const command = fx.app.commands.find((c) => c.name === 'tags:pivot') as Command | undefined
  if (command === undefined) throw new Error('tags:pivot is not registered')
  const lines: string[] = []
  const out = {
    success: (line: string) => lines.push(line),
    info: (line: string) => lines.push(line),
  }
  return { lines, run: (table, flags = {}) => command.run({ args: { table }, flags, out }) }
}

async function failure(work: Promise<unknown>): Promise<string> {
  try {
    await work
  } catch (error) {
    if (error instanceof TagsError) return error.message
    throw error
  }
  return 'ok'
}

describe('provider', () => {
  it('fails the boot on an invalid config, naming the setting', async () => {
    await expect(tagsApp({ settings: { models: { posts: { pivott: 'x' } } } })).rejects.toThrow(
      /models\.posts\.pivott must be one of/,
    )
  })

  it('binds the service, and tags() finds it inside the app only', async () => {
    const fx = await tagsApp()
    expect(fx.app.make(TagServiceToken)).toBeInstanceOf(TagService)
    expect(await fx.as(undefined, async (service) => service === tags())).toBe(true)
    expect(() => tags()).toThrow()
  })

  it('says tags_not_installed when the provider is missing', async () => {
    const fx = await tagsApp()
    const { Application } = await import('@strutvane/framework')
    const bare = Application.configure({
      basePath: fx.basePath,
      env: { APP_ENV: 'testing' },
    }).create()
    await expect(bare.run(async () => tags())).rejects.toMatchObject({ code: 'tags_not_installed' })
  })

  it('warns when no model is taggable and when tables are missing', async () => {
    const none = await tagsApp({ settings: null })
    expect(none.logger.messages('warn')).toContain('tags: no model is taggable')
    const missing = await tagsApp({ settings: { models: { posts: {}, deals: {} } }, tables: false })
    const warnings = missing.logger.messages('warn')
    expect(warnings).toContain('tags: the tags table is not in the schema')
    expect(warnings).toContain('tags: a taggable table is not in the schema')
    expect(warnings).toContain('tags: a pivot table is not in the schema')
    const fine = await tagsApp()
    expect(fine.logger.messages('warn')).toEqual([])
  })

  it('serves no routes when routes is false, and moves them with path', async () => {
    const off = await tagsApp({ settings: { models: { posts: {} }, routes: false } })
    expect((await off.call('GET', '/api/_tags', { actor: actor('1') })).status).toBe(404)
    const moved = await tagsApp({ settings: { models: { posts: {} }, path: '/api/_labels' } })
    expect((await moved.call('GET', '/api/_labels', { actor: actor('1') })).status).toBe(200)
    expect((await moved.call('GET', '/api/_tags', { actor: actor('1') })).status).toBe(404)
  })
})

describe('tags:pivot', () => {
  it('writes a pivot migration from the schema, once', async () => {
    const fx = await tagsApp({ settings: { models: { posts: {} } } })
    const command = pivotOf(fx)
    const first = await command.run('posts')
    expect(first.data).toEqual({
      written: true,
      file: '2026_12_13_100000_create_post_tag_table.ts',
    })
    const source = readFileSync(
      join(fx.basePath, 'database', 'migrations', first.data.file),
      'utf8',
    )
    expect(source).toContain("t.foreignId('post_id').constrained('posts').cascadeOnDelete()")
    expect(source).not.toContain('t.tenant(')
    expect(command.lines.join('\n')).toContain("belongsToMany(Tag, 'post_tag')")
    expect(command.lines.join('\n')).not.toContain('under models in config/tags.ts')
    fx.clock.advance(1000)
    expect((await command.run('posts')).data).toEqual({ written: false, file: first.data.file })
    expect(readdirSync(join(fx.basePath, 'database', 'migrations'))).toHaveLength(1)
  })

  it('follows UUID keys, the tenant column of tags, and --pivot; says what to add to the config', async () => {
    const fx = await tagsApp({ tenancy: true, settings: { models: {} } })
    const command = pivotOf(fx)
    const projects = await command.run('projects', { pivot: 'project_labels' })
    const source = readFileSync(
      join(fx.basePath, 'database', 'migrations', projects.data.file),
      'utf8',
    )
    expect(projects.data.file).toMatch(/_create_project_labels_table\.ts$/)
    expect(source).toContain("t.foreignUuid('project_id').constrained('projects')")
    expect(source).toContain("t.tenant('tenant_id')")
    expect(command.lines.join('\n')).toContain(
      "Add projects: {} (with pivot: 'project_labels') under models",
    )
  })

  it('refuses what it can’t make taggable', async () => {
    const fx = await tagsApp({ settings: { models: {} } })
    const command = pivotOf(fx)
    expect(await failure(command.run('tags'))).toContain(
      '<table> must be a table name other than tags',
    )
    expect(await failure(command.run('Posts; drop'))).toContain('<table> must be')
    expect(await failure(command.run('posts', { pivot: 'bad name' }))).toContain('--pivot must be')
    expect(await failure(command.run('posts', { pivot: 'tags' }))).toContain(
      '--pivot must name a table of its own',
    )
    expect(await failure(command.run('invoices'))).toContain(
      'The table invoices is not in the schema',
    )
    expect(await failure(command.run('users'))).toContain('users is a framework or identity table')
    const bare = await tagsApp({ settings: { models: {} }, tables: false })
    expect(await failure(pivotOf(bare).run('posts'))).toContain(
      'The tags table is not in the schema',
    )
    expect(existsSync(join(fx.basePath, 'database', 'migrations'))).toBe(false)
  })
})

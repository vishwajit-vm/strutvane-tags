/**
 * The installer through the framework's real installer kit (staged, transactional writes), on a
 * skeleton-shaped app: what it writes, tenancy detection, idempotence, and a clean uninstall.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replayInSandbox } from '@strutvane/framework/database'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import { describe, expect, it } from 'vitest'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_PATH,
  migrationSource,
  POLICY_PATH,
  POLICY_SOURCE,
  pivotMigrationSource,
} from '../src/install/stubs.ts'
import installerDefault, { installer } from '../src/installer.ts'
import { tempDir } from './helpers/app.ts'

const PROVIDERS = `// The service providers that run at boot.
import type { AnyProvider } from '@strutvane/framework'
import { AppServiceProvider } from '../app/providers/app.provider.ts'

const providers: readonly AnyProvider[] = [AppServiceProvider]

export default providers
`

const CONFIG_INDEX = `import type { ConfigFiles } from '@strutvane/framework'
import app from './app.ts'

export default { app } satisfies ConfigFiles
`

/** The skeleton's own config/tenancy.ts (its comment mentions `enabled: true`). */
const TENANCY = (
  enabled: boolean,
  column = 'tenant_id',
): string => `// Teams are off. The installer writes \`enabled: true\` when you answer yes to teams.
/* enabled: true in a block comment too */
export default {
  enabled: ${enabled},
  column: '${column}',
}
`

function skeleton(tenancy?: boolean, column?: string): string {
  const root = tempDir('tags-install-')
  for (const dir of [
    'bootstrap',
    'config',
    join('database', 'migrations'),
    join('app', 'policies'),
  ])
    mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'bootstrap', 'providers.ts'), PROVIDERS)
  writeFileSync(join(root, 'config', 'index.ts'), CONFIG_INDEX)
  if (tenancy !== undefined)
    writeFileSync(join(root, 'config', 'tenancy.ts'), TENANCY(tenancy, column))
  writeFileSync(join(root, '.env'), 'APP_NAME=Blog\n')
  writeFileSync(join(root, '.env.example'), 'APP_NAME=\n')
  writeFileSync(join(root, 'package.json'), '{ "name": "blog", "private": true }\n')
  return root
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

describe('installer', () => {
  it('writes config, policy and migration and lists the provider and config, without env keys', async () => {
    const root = skeleton()
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(read(root, CONFIG_PATH)).toBe(CONFIG_SOURCE)
    expect(read(root, POLICY_PATH)).toBe(POLICY_SOURCE)
    expect(read(root, MIGRATION_PATH)).toContain("'tags'")
    expect(read(root, MIGRATION_PATH)).not.toContain('t.tenant(')
    expect(read(root, '.env')).toBe('APP_NAME=Blog\n')
    expect(read(root, 'bootstrap/providers.ts')).toContain(
      "import { TagsServiceProvider } from '@strutvane/tags/provider'",
    )
    expect(read(root, 'bootstrap/providers.ts')).toMatch(
      /\[AppServiceProvider, TagsServiceProvider\]/,
    )
    expect(read(root, 'config/index.ts')).toContain("import tags from './tags.ts'")
    expect(installerDefault).toBe(installer)
  })

  it('detects tenancy from config/tenancy.ts, ignoring comments; an answer wins', async () => {
    const on = skeleton(true)
    await runInstaller(installer, { projectRoot: on })
    expect(read(on, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
    const off = skeleton(false)
    await runInstaller(installer, { projectRoot: off })
    expect(read(off, MIGRATION_PATH)).not.toContain('t.tenant(')
    const forced = skeleton(false)
    await runInstaller(installer, { projectRoot: forced, answers: { tenancy: true } })
    expect(read(forced, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
  })

  it('uses the app’s tenant column', async () => {
    const root = skeleton(true, 'team_id')
    await runInstaller(installer, { projectRoot: root })
    const replay = await replayInSandbox(join(root, 'database', 'migrations'))
    const table = replay.state.tables.find((t) => t.name === 'tags')
    expect(table?.columns.find((c) => c.tenant === true)?.name).toBe('team_id')
    expect(table?.indexes.find((i) => i.unique && i.columns.includes('slug'))?.columns).toEqual([
      'team_id',
      'type',
      'slug',
    ])
    expect(() => migrationSource(true, "x'); drop")).toThrow(/lowercase column name/)
  })

  it('is idempotent and keeps the app’s own files', async () => {
    const root = skeleton()
    writeFileSync(join(root, CONFIG_PATH), '// mine\nexport default {}\n')
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, CONFIG_PATH)).toBe('// mine\nexport default {}\n')
    expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
  })

  it('uninstalls the provider and config entry, and keeps files and data', async () => {
    const root = skeleton()
    await runInstaller(installer, { projectRoot: root })
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
    expect(read(root, 'config/index.ts')).toBe(CONFIG_INDEX)
    expect(read(root, MIGRATION_PATH)).toContain("'tags'")
  })

  it.each([false, true])(
    'the written migrations replay in the framework sandbox, internal (tenancy %s)',
    async (tenancy) => {
      const root = skeleton(tenancy)
      await runInstaller(installer, { projectRoot: root })
      writeFileSync(
        join(root, 'database', 'migrations', '2026_01_01_000000_create_posts_table.ts'),
        `import { migration } from '@strutvane/framework/schema'
export default migration({
  up(schema) { schema.create('posts', (t) => { t.id()${tenancy ? '; t.tenant()' : ''}; t.string('title') }) },
  down(schema) { schema.dropIfExists('posts') },
})
`,
      )
      writeFileSync(
        join(root, 'database', 'migrations', '2026_12_14_000000_create_post_tag_table.ts'),
        pivotMigrationSource({
          table: 'posts',
          pivot: 'post_tag',
          foreignKey: 'post_id',
          keyKind: 'id',
          tenancy,
        }),
      )
      const replay = await replayInSandbox(join(root, 'database', 'migrations'))
      const tags = replay.state.tables.find((t) => t.name === 'tags')
      const pivot = replay.state.tables.find((t) => t.name === 'post_tag')
      // Never routed by the generated CRUD API: the package is the only writer.
      expect(tags?.internal).toBe(true)
      expect(pivot?.internal).toBe(true)
      expect(tags?.columns.some((c) => c.tenant === true)).toBe(tenancy)
      expect(pivot?.columns.find((c) => c.name === 'post_id')?.references).toMatchObject({
        table: 'posts',
        onDelete: 'cascade',
        ...(tenancy ? { tenant: { column: 'tenant_id', parentColumn: 'tenant_id' } } : {}),
      })
      expect(pivot?.columns.find((c) => c.name === 'tag_id')?.references).toMatchObject({
        table: 'tags',
        onDelete: 'cascade',
      })
    },
  )

  it('refuses unsafe names in a pivot spec', () => {
    expect(() =>
      pivotMigrationSource({
        table: "posts'); drop",
        pivot: 'p',
        foreignKey: 'k',
        keyKind: 'id',
        tenancy: false,
      }),
    ).toThrow(/not a valid table or column name/)
    expect(
      pivotMigrationSource({
        table: 'projects',
        pivot: 'project_tag',
        foreignKey: 'project_id',
        keyKind: 'uuid',
        tenancy: false,
      }),
    ).toContain("t.foreignUuid('project_id')")
  })
})

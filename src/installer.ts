/**
 * `@strutvane/tags/installer`: what `node strut install:tags` (and `node strut add tags`) does to
 * an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. writes `config/tags.ts` and `app/policies/tag.policy.ts` (never overwriting yours);
 * 2. writes the `create_tags_table` migration (fixed name: installing twice never makes a second
 *    copy), with the tenant column when the app has tenancy (`--tenancy` / `--no-tenancy`, else
 *    `config/tenancy.ts` saying `enabled: true`);
 * 3. lists `TagsServiceProvider` in `bootstrap/providers.ts` and `tags` in `config/index.ts` (the
 *    devkit's `AppPatcher`: a file it doesn't recognise is left alone and the lines to add are
 *    printed).
 *
 * No `.env` keys: nothing about tags depends on the environment. Every step is idempotent and
 * independent of other packages, so the install order never changes the result (ECOSYSTEM rule 3).
 *
 * Uninstall removes the provider and the config-index entry, and keeps the config file, the
 * policy, the migrations and the tables (dropping data is a migration's decision, never a side
 * effect).
 *
 * @module
 */
import type { DevkitInstallContext, DevkitInstaller } from '@strutvane/framework/devkit'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_PATH,
  migrationSource,
  POLICY_PATH,
  POLICY_SOURCE,
} from './install/stubs.ts'

const PROVIDER = { specifier: '@strutvane/tags/provider', name: 'TagsServiceProvider' }
const CONFIG = { specifier: './tags.ts', name: 'tags' }

/**
 * The installer (see the module docs).
 *
 * @example
 * await runInstaller(installer, { projectRoot: '/srv/shop', answers: { tenancy: true } })
 */
export const installer: DevkitInstaller = {
  name: '@strutvane/tags',
  description: 'Tags: config, tag policy, tags migration and provider',
  async install(ctx: DevkitInstallContext): Promise<void> {
    await writeOnce(ctx, CONFIG_PATH, CONFIG_SOURCE)
    await writeOnce(ctx, POLICY_PATH, POLICY_SOURCE)
    if (!(await ctx.fs.exists(MIGRATION_PATH))) {
      const { tenancy, column } = await tenancyOf(ctx)
      await ctx.fs.write(MIGRATION_PATH, migrationSource(tenancy, column))
      ctx.log.info(
        tenancy
          ? `Tenancy is on: tags get the tenant column ${column} (and row-level security on PostgreSQL).`
          : 'Tenancy is off: tags are shared by the whole app. If the app has teams, run install:tags --tenancy before migrating.',
      )
    }
    await ctx.app.addProvider(PROVIDER)
    await ctx.app.addConfig(CONFIG)
    ctx.log.info('Run `node strut migrate` to create the tags table.')
    ctx.log.info(
      'Make a table taggable with `node strut tags:pivot <table>` and list it under models in config/tags.ts; say who may manage tags in app/policies/tag.policy.ts.',
    )
  },
  async uninstall(ctx: DevkitInstallContext): Promise<void> {
    await ctx.app.removeProvider(PROVIDER)
    await ctx.app.removeConfig(CONFIG)
    ctx.log.info(
      `Kept ${CONFIG_PATH}, ${POLICY_PATH}, the migrations and the tables. Remove them yourself if you no longer need them.`,
    )
  },
}

export default installer

async function writeOnce(ctx: DevkitInstallContext, path: string, source: string): Promise<void> {
  if (await ctx.fs.exists(path)) ctx.log.info(`${path} exists; kept as it is.`)
  else await ctx.fs.write(path, source)
}

/**
 * Does the app use tenancy, and with which column? An explicit answer (`--tenancy` /
 * `--no-tenancy`) wins; otherwise `config/tenancy.ts` (plain data in the skeleton) saying
 * `enabled: true`, and its `column` (default `tenant_id`). Comments are ignored: the skeleton's
 * own comment mentions `enabled: true` in prose.
 */
async function tenancyOf(
  ctx: DevkitInstallContext,
): Promise<{ readonly tenancy: boolean; readonly column: string }> {
  const exists = await ctx.fs.exists('config/tenancy.ts')
  const code = exists
    ? (await ctx.fs.read('config/tenancy.ts'))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"])\/\/.*$/gm, '$1')
    : ''
  const column = /\bcolumn\s*:\s*['"]([a-z][a-z0-9_]{0,62})['"]/.exec(code)?.[1] ?? 'tenant_id'
  const answer = ctx.answers['tenancy']
  const tenancy = typeof answer === 'boolean' ? answer : /\benabled\s*:\s*true\b/.test(code)
  return { tenancy, column }
}

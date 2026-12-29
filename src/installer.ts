/**
 * `@strutvane/tags/installer`: what `node strut install:tags` (and `node strut add tags`) does to
 * an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. writes `config/tags.ts` and `app/policies/tag.policy.ts` (never overwriting yours);
 * 2. writes the `create_tags_table` migration (fixed name: installing twice never makes a second
 *    copy), with the tenant column when the app has tenancy (`--tenancy` / `--no-tenancy`, else
 *    `config/tenancy.ts`, quoted keys or not: `install/tenancy.ts`). An unclear setting, or an
 *    existing migration that disagrees with it, stops the install before anything is written,
 *    with the steps to fix it;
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
import { planTenancy } from './install/tenancy.ts'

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
    // First, before anything is written: an unclear tenancy setting or a migration that
    // disagrees with it stops the install (A-15, A-16).
    const { tenancy, column, keep } = await planTenancy(ctx, {
      migrationPath: MIGRATION_PATH,
      command: 'install:tags',
    })
    await writeOnce(ctx, CONFIG_PATH, CONFIG_SOURCE)
    await writeOnce(ctx, POLICY_PATH, POLICY_SOURCE)
    if (keep)
      ctx.log.info(`${MIGRATION_PATH} exists and matches the tenancy setting; kept as it is.`)
    else await ctx.fs.write(MIGRATION_PATH, migrationSource(tenancy, column))
    ctx.log.info(
      tenancy
        ? `Tenancy is on: tags get the tenant column ${column} (and row-level security on PostgreSQL).`
        : 'Tenancy is off: tags are shared by the whole app. If the app has teams, run install:tags --tenancy before migrating.',
    )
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

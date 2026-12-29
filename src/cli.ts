/**
 * The `strutvane.commands` module (package.json): `tags:pivot` as the CLI loads it.
 *
 * **Why this exists (acceptance A-14, 2026-12-29).** `node strut` builds its command table from
 * the built-ins, each installed package's `strutvane.commands` module and the app's own
 * `withCommands([…])`. It does **not** run providers to find commands, so the command the
 * provider adds with `app.addCommand()` answered "Unknown command", and no table could be made
 * taggable (the README's install step). The CLI imports this module from the app's
 * `node_modules` (only from there: see the framework's contribution rules).
 *
 * The provider still adds the same command to `app.commands` (in-process callers and tests use
 * it); both come from the one {@link pivotCommand} factory, and a test keeps them equal.
 *
 * Each run boots the app (config, the database connection the schema is read from), runs inside
 * the app's scope with no tenant (an operator's tool, like the framework's own `app.commands`),
 * and always shuts the app down afterwards.
 *
 * Failure scenarios:
 * - **No `bootstrap/app.ts`:** the framework's own `missing_bootstrap` error, with its hint.
 * - **The app fails to boot** (an invalid `config/tags.ts`): the boot error; the app is still
 *   shut down.
 *
 * @module
 */
import { type Application, loadApplication } from '@strutvane/framework'
import type { AnyCommand } from '@strutvane/framework/console'
import { ClockToken } from '@strutvane/framework/core'
import { runWithoutTenant } from '@strutvane/framework/database'
import { pivotCommand } from './commands.ts'
import { CONFIG_KEY, resolveSettings, type TagsSettings } from './settings.ts'

/** How a command reaches the app (tests replace the loader). */
export interface CliDeps {
  /** Import `<root>/bootstrap/app.ts` without booting it. Default: the framework's loader. */
  readonly load: (root: string) => Promise<Application>
}

const DEFAULT_DEPS: CliDeps = { load: loadApplication }

/**
 * Wrap commands so each one runs inside a freshly booted app. `build` receives an accessor for
 * that app: call it only while a command runs (it throws otherwise).
 *
 * @example
 * const commands = bootedCommands((app) => [defineCommand({ name: 'x:y', description: '…', run: () => app().run(work) })])
 */
export function bootedCommands(
  build: (app: () => Application) => readonly AnyCommand[],
  deps: CliDeps = DEFAULT_DEPS,
): AnyCommand[] {
  let current: Application | undefined
  const app = (): Application => {
    if (current === undefined)
      throw new Error('The app is only available while a tags command runs.')
    return current
  }
  return build(app).map(
    (command): AnyCommand => ({
      ...command,
      async run(ctx) {
        const loaded = await deps.load(ctx.requireProject().root)
        try {
          await loaded.boot()
          current = loaded
          return await runWithoutTenant(`node strut ${command.name}`, () => command.run(ctx))
        } finally {
          current = undefined
          // A failed or half-finished boot may hold connections too (framework releaseApp).
          if (loaded.state === 'booted' || loaded.state === 'failed' || loaded.state === 'booting')
            await loaded.shutdown().catch(() => undefined)
        }
      },
    }),
  )
}

/**
 * The tags settings of a booted app, read the way the provider reads them (`config/tags.ts`).
 *
 * @example
 * settingsOf(app).models // { posts: { … } }
 */
export function settingsOf(app: Application): TagsSettings {
  const repository = app.configRepository
  return resolveSettings(repository.has(CONFIG_KEY) ? repository.get(CONFIG_KEY) : undefined)
}

/**
 * Every command of the package, each booting the app it runs in.
 *
 * @example
 * const names = cliCommands().map((c) => c.name) // ['tags:pivot']
 */
export function cliCommands(deps: CliDeps = DEFAULT_DEPS): AnyCommand[] {
  return bootedCommands(
    (app) => [
      pivotCommand({
        get basePath() {
          return app().basePath
        },
        settings: () => settingsOf(app()),
        now: () => app().make(ClockToken).now(),
        run: (work) => app().run(work),
      }),
    ],
    deps,
  )
}

const commands: AnyCommand[] = cliCommands()

export default commands

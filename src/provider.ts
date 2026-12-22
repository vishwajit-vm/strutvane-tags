/**
 * `@strutvane/tags/provider`: wires tags into an app. The installer lists
 * {@link TagsServiceProvider} in `bootstrap/providers.ts`.
 *
 * It connects to the app only through the framework's public seams (integration map):
 *
 * - **Container tokens:** its own `TagServiceToken` (what `tags()` returns); `PolicyRegistryToken`,
 *   `LoggerToken` and `ClockToken` from the framework.
 * - **HTTP:** the JSON API, added with `app.addRoutes` under `path` in the `api` group (CSRF on
 *   unsafe methods, rate limiting).
 * - **Console:** `tags:pivot`.
 *
 * Failure scenarios:
 * - **Invalid `config/tags.ts`:** the boot fails naming the setting.
 * - **No models listed:** one warning at boot; tags themselves still work.
 * - **A table, the `tags` table or a pivot missing from the schema** (a migration not run): one
 *   warning per table at boot, naming the command that fixes it; requests that need it answer
 *   `503 tags_unavailable`, and the rest of the app is unaffected.
 *
 * @module
 */
import { type Application, PolicyRegistryToken, ServiceProvider } from '@strutvane/framework'
import { ClockToken, LoggerToken } from '@strutvane/framework/core'
import { pivotCommand } from './commands.ts'
import { createHandlers, type TagsHandlers } from './http/handlers.ts'
import { TAGS_TABLE } from './names.ts'
import { rowModel } from './orm.ts'
import { TagService } from './service.ts'
import { CONFIG_KEY, resolveSettings, type TagsSettings } from './settings.ts'
import { TagServiceToken } from './tokens.ts'

export { TAG_TARGET } from './policy.ts'
export { TagServiceToken } from './tokens.ts'

/**
 * The service provider (see the module docs).
 *
 * @example
 * // bootstrap/providers.ts
 * const providers: readonly AnyProvider[] = [AppServiceProvider, TagsServiceProvider]
 */
export class TagsServiceProvider extends ServiceProvider {
  #settings: TagsSettings | undefined

  /** The resolved settings (after `register()`). */
  get settings(): TagsSettings | undefined {
    return this.#settings
  }

  override register(app: Application): void {
    const repository = app.configRepository
    const settings = resolveSettings(
      repository.has(CONFIG_KEY) ? repository.get(CONFIG_KEY) : undefined,
    )
    this.#settings = settings
    const service = new TagService(settings)
    app.container.value(TagServiceToken, service)
    if (settings.routes) {
      // Resolved on first use: the logger and policies are bound by the time a request arrives.
      let handlers: TagsHandlers | undefined
      const ready = (): TagsHandlers => {
        handlers ??= createHandlers({
          service,
          policies: () => app.make(PolicyRegistryToken),
          logger: app.make(LoggerToken).child({ module: 'tags' }),
          tenancy: tenancyOn(app),
        })
        return handlers
      }
      app.addRoutes(
        (router) => {
          router.get('/', (ctx) => ready().list(ctx)).name('tags.index')
          router.post('/', (ctx) => ready().create(ctx)).name('tags.store')
          router.get('/{tag}', (ctx) => ready().show(ctx)).name('tags.show')
          router.patch('/{tag}', (ctx) => ready().update(ctx)).name('tags.update')
          router.delete('/{tag}', (ctx) => ready().destroy(ctx)).name('tags.destroy')
          router.get('/{table}/{id}', (ctx) => ready().recordTags(ctx)).name('tags.record')
          router.put('/{table}/{id}', (ctx) => ready().sync(ctx)).name('tags.sync')
          router.post('/{table}/{id}/attach', (ctx) => ready().attach(ctx)).name('tags.attach')
          router.post('/{table}/{id}/detach', (ctx) => ready().detach(ctx)).name('tags.detach')
        },
        { prefix: settings.path, group: 'api' },
      )
    }
    app.addCommand(
      pivotCommand({
        basePath: app.basePath,
        settings: () => settings,
        now: () => app.make(ClockToken).now(),
        run: (work) => app.run(work),
      }),
    )
  }

  override boot(app: Application): void {
    const settings = this.#settings ?? resolveSettings(undefined)
    const logger = app.make(LoggerToken).child({ module: 'tags' })
    const models = Object.values(settings.models)
    if (models.length === 0)
      logger.warn('tags: no model is taggable', {
        hint: 'List tables under models in config/tags.ts, for example models: { posts: {} }, and run node strut tags:pivot posts.',
      })
    // Pivots have an id too, so the ORM's table facts find every one of these tables.
    const missing = (table: string): boolean => {
      try {
        rowModel(table).info()
        return false
      } catch {
        return true
      }
    }
    if (missing(TAGS_TABLE))
      logger.warn('tags: the tags table is not in the schema', {
        hint: 'Run node strut migrate (node strut install:tags writes its migration).',
      })
    for (const model of models) {
      if (missing(model.table))
        logger.warn('tags: a taggable table is not in the schema', {
          table: model.table,
          hint: 'Create it in a migration and run node strut migrate, or remove it from config/tags.ts.',
        })
      if (missing(model.pivot))
        logger.warn('tags: a pivot table is not in the schema', {
          table: model.table,
          pivot: model.pivot,
          hint: `Run node strut tags:pivot ${model.table}, then node strut migrate.`,
        })
    }
  }
}

export default TagsServiceProvider

/** Does the app use tenancy (`config/tenancy.ts` saying `enabled: true`)? */
function tenancyOn(app: Application): boolean {
  const repository = app.configRepository
  const tenancy: unknown = repository.has('tenancy') ? repository.get('tenancy') : undefined
  return (
    typeof tenancy === 'object' &&
    tenancy !== null &&
    (tenancy as { readonly enabled?: unknown }).enabled === true
  )
}

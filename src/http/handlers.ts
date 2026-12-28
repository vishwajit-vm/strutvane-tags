/**
 * The JSON API (RFC §6), mounted under `path` (default `/api/_tags`) in the app's `api` group:
 *
 * | Route | Needs |
 * |---|---|
 * | `GET /` | `viewAny` on `Tag`; each listed tag also passes `view` |
 * | `POST /` | `create` on `Tag` |
 * | `GET /{tag}` | `view` on the tag (else the same 404 as a missing one) |
 * | `PATCH /{tag}` | `view` (404) and `update` (403) on the tag |
 * | `DELETE /{tag}` | `view` (404) and `delete` (403) on the tag |
 * | `GET /{table}/{id}` | `view` on the record under its model's policy (else 404) |
 * | `PUT /{table}/{id}`, `POST …/attach`, `POST …/detach` | record `view` (404) and `update` (403) |
 *
 * **Deny by default, without enumeration:** an unlisted table, a malformed key, a missing,
 * trashed or foreign record and a record the caller may not view all answer the same
 * `404 tags_not_found`; so do a missing, foreign or hidden tag.
 *
 * **Tenancy:** every query runs in the request's tenant scope (the app sets it); a request without
 * a tenant in a tenancy app is `403 tags_tenant_required`.
 *
 * Errors the framework raises for the request itself (415, 413, malformed JSON) are left to the
 * framework's own problem rendering; anything unexpected is logged by name only (a database error
 * message can quote data) and answered `503 tags_unavailable`.
 *
 * @module
 */
import type { AuthUser, HttpContext, PolicyRegistry } from '@strutvane/framework'
import type { Logger } from '@strutvane/framework/contracts'
import { currentTenant } from '@strutvane/framework/database'
import { isTagsError, isTenantRequired, TagsError } from '../errors.ts'
import { checkRefsBody } from '../input.ts'
import { TABLE_NAME } from '../names.ts'
import type { TaggableRow } from '../orm.ts'
import { mayRecord, mayTag, policyGuard } from '../policy.ts'
import { type TagService, viewOf } from '../service.ts'
import { parseListQuery, parseNoQuery, parseRecordQuery } from './query.ts'
import { json, problem, problemFrom } from './respond.ts'

/**
 * What the handlers need.
 *
 * @example
 * createHandlers({ service, policies: () => app.make(PolicyRegistryToken), logger, tenancy: false })
 */
export interface HandlerOptions {
  readonly service: TagService
  /** The app's policy registry, resolved per request. */
  readonly policies: () => PolicyRegistry
  readonly logger: Logger
  /** The app uses tenancy (`config/tenancy.ts`): every route then needs a current tenant. */
  readonly tenancy: boolean
}

/**
 * The route handlers.
 *
 * @example
 * router.get('/', (ctx) => handlers.list(ctx))
 */
export interface TagsHandlers {
  list(ctx: HttpContext): Promise<Response>
  create(ctx: HttpContext): Promise<Response>
  show(ctx: HttpContext): Promise<Response>
  update(ctx: HttpContext): Promise<Response>
  destroy(ctx: HttpContext): Promise<Response>
  recordTags(ctx: HttpContext): Promise<Response>
  sync(ctx: HttpContext): Promise<Response>
  attach(ctx: HttpContext): Promise<Response>
  detach(ctx: HttpContext): Promise<Response>
}

type Mode = 'attach' | 'detach' | 'sync'

/**
 * Build the handlers (see the module docs).
 *
 * @example
 * const handlers = createHandlers(options)
 */
export function createHandlers(options: HandlerOptions): TagsHandlers {
  const { service } = options

  const serve = async (
    ctx: HttpContext,
    work: (user: AuthUser, registry: PolicyRegistry) => Promise<Response>,
  ): Promise<Response> => {
    try {
      if (ctx.user === null) return problem('tags_unauthenticated')
      // Before anything else: without a team, every route answers alike (taggable tables and
      // existing tags are not told apart by a 403 from one and a 404 from another).
      if (options.tenancy && currentTenant() === undefined) return problem('tags_tenant_required')
      return await work(ctx.user, options.policies())
    } catch (error) {
      if (isTagsError(error)) return problemFrom(error)
      if (isTenantRequired(error)) return problem('tags_tenant_required')
      if (isRequestError(error)) throw error
      options.logger.warn('tags: a request failed', {
        error: error instanceof Error ? error.name : typeof error,
        code: errorCode(error),
      })
      return problem('tags_unavailable')
    }
  }

  /** The tag in the URL, if the caller may view it; otherwise the same 404 for every reason. */
  const visibleTag = async (ctx: HttpContext, registry: PolicyRegistry, user: AuthUser) => {
    const row = await service.tagRow(ctx.param('tag'))
    if (row === undefined || !(await mayTag(registry, 'view', user, viewOf(row))))
      throw new TagsError('tags_not_found')
    return row
  }

  /** The record in the URL, if the caller may view it; otherwise the same 404 for every reason. */
  const visibleRecord = async (
    ctx: HttpContext,
    registry: PolicyRegistry,
    user: AuthUser,
  ): Promise<{ readonly row: TaggableRow; readonly model: string }> => {
    const table = ctx.param('table')
    if (!TABLE_NAME.test(table) || !Object.hasOwn(service.settings.models, table))
      throw new TagsError('tags_not_found')
    const model = service.taggable(table).model
    const row = await service.record(table, ctx.param('id'))
    if (row === undefined || !(await mayRecord(registry, model, 'view', user, row)))
      throw new TagsError('tags_not_found')
    return { row, model }
  }

  const change = (mode: Mode) => (ctx: HttpContext) =>
    serve(ctx, async (user, registry) => {
      parseNoQuery(ctx.query)
      const { row, model } = await visibleRecord(ctx, registry, user)
      if (!(await mayRecord(registry, model, 'update', user, row))) return problem('tags_forbidden')
      const body = checkRefsBody(await ctx.body(), service.settings)
      const result = await service.change(row, mode, body.refs, {
        type: body.type,
        guard: policyGuard(registry, user),
      })
      return json(200, {
        data: result.tags,
        meta: { attached: result.attached, detached: result.detached },
      })
    })

  return {
    list: (ctx) =>
      serve(ctx, async (user, registry) => {
        if (!(await mayTag(registry, 'viewAny', user))) return problem('tags_forbidden')
        const query = parseListQuery(ctx.query)
        // The guard filters before paging, so a page and its cursor only reflect tags the
        // reader may view.
        const page = await service.list({
          ...(query.type === undefined ? {} : { type: query.type }),
          ...(query.search === undefined ? {} : { search: query.search }),
          ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
          limit: query.limit,
          guard: policyGuard(registry, user),
        })
        return json(200, {
          data: page.data,
          meta: { limit: page.limit, next_cursor: page.nextCursor },
        })
      }),
    create: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        // `create` sees the would-be tag (its type, name and slug), so the body is checked first.
        const body: unknown = await ctx.body()
        return json(201, { data: await service.create(body, policyGuard(registry, user)) })
      }),
    show: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        return json(200, { data: viewOf(await visibleTag(ctx, registry, user)) })
      }),
    update: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const row = await visibleTag(ctx, registry, user)
        if (!(await mayTag(registry, 'update', user, viewOf(row)))) return problem('tags_forbidden')
        const body: unknown = await ctx.body()
        return json(200, { data: await service.update(Number(row['id']), body) })
      }),
    destroy: (ctx) =>
      serve(ctx, async (user, registry) => {
        parseNoQuery(ctx.query)
        const row = await visibleTag(ctx, registry, user)
        if (!(await mayTag(registry, 'delete', user, viewOf(row)))) return problem('tags_forbidden')
        await service.delete(Number(row['id']))
        return json(204, null)
      }),
    recordTags: (ctx) =>
      serve(ctx, async (user, registry) => {
        const type = parseRecordQuery(ctx.query)
        const { row } = await visibleRecord(ctx, registry, user)
        return json(200, {
          data: await service.visibleTags(row, type, policyGuard(registry, user)),
        })
      }),
    sync: change('sync'),
    attach: change('attach'),
    detach: change('detach'),
  }
}

/** A 4xx the framework raised about the request itself (415, 413, malformed JSON). */
function isRequestError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const status = (error as { readonly status?: unknown }).status
  return typeof status === 'number' && status >= 400 && status < 500
}

function errorCode(error: unknown): string | undefined {
  const code = error instanceof Error ? (error as { readonly code?: unknown }).code : undefined
  return typeof code === 'string' && /^[a-z0-9_]{1,64}$/i.test(code) ? code : undefined
}

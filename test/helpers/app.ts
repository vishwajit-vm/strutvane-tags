/**
 * Shared test setup: a real booted v2 `Application` with the tags provider, a real database
 * (SQLite through `node:sqlite`, or PGlite: real PostgreSQL in WebAssembly), the app's migrations
 * plus the installer's own `tags` migration and generated pivots, replayed through the framework's
 * real migration sandbox and run with its real migrator (so the tenant variant gets composite
 * foreign keys and, on PostgreSQL, the ADR-0007 row-level-security policies).
 *
 * Tables: `posts` (integer ids, soft deletes, tenant), `projects` (UUID ids, tenant), `countries`
 * (global in the tenancy variant), each with its pivot.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import {
  Application,
  type AuthUser,
  DatabaseConnectionToken,
  defineConfig,
  type Policy,
  PolicyRegistryToken,
  ServiceProvider,
} from '@strutvane/framework'
import {
  type Actor,
  HTTP_HOOKS,
  type HttpRequestHookPayload,
  type LogFields,
  type Logger,
  type LogLevel,
} from '@strutvane/framework/contracts'
import { type Clock, ClockToken, HooksToken, LoggerToken } from '@strutvane/framework/core'
import {
  Connection,
  Model,
  pgliteDriver,
  registerSchema,
  replayInSandbox,
  runMigrations,
  runWithoutTenant,
  runWithTenant,
  sql,
  sqliteDriver,
  unsafeRaw,
} from '@strutvane/framework/database'
import { afterEach } from 'vitest'
import {
  MIGRATION_FILE_NAME,
  migrationSource,
  pivotMigrationSource,
} from '../../src/install/stubs.ts'
import { TagsServiceProvider } from '../../src/provider.ts'
import type { TagService } from '../../src/service.ts'
import { tags } from '../../src/tags.ts'

/** A generated 32-byte key (never a fixed test value). */
export const APP_KEY: string = `base64:${randomBytes(32).toString('base64')}`

/** Tenant ids (the framework requires UUIDs). */
export const TENANT_A = '01937e2a-0000-7000-8000-00000000000a'
export const TENANT_B = '01937e2a-0000-7000-8000-00000000000b'

/** A logger that keeps every entry. */
export class MemoryLogger implements Logger {
  readonly entries: { level: LogLevel; message: string; fields: LogFields | undefined }[] = []
  trace(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'trace', message, fields })
  }
  debug(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'debug', message, fields })
  }
  info(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'info', message, fields })
  }
  warn(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'warn', message, fields })
  }
  error(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'error', message, fields })
  }
  fatal(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'fatal', message, fields })
  }
  child(): Logger {
    return this
  }
  isLevelEnabled(): boolean {
    return true
  }
  async flush(): Promise<void> {}
  /** Messages at one level. */
  messages(level: LogLevel): string[] {
    return this.entries.filter((e) => e.level === level).map((e) => e.message)
  }
}

/** A clock that only moves when told to. */
export class StepClock implements Clock {
  #now: number
  constructor(start: number = Date.UTC(2026, 11, 13, 10, 0, 0)) {
    this.#now = start
  }
  now(): number {
    return this.#now
  }
  advance(ms: number): void {
    this.#now += ms
  }
}

const temps: string[] = []
const cleanups: (() => Promise<void>)[] = []

/** A fresh temp folder, removed after the test. */
export function tempDir(prefix = 'tags-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** An actor for `call()`; `tenantId` becomes the request's tenant (the test hook below). */
export function actor(id: string, roles: readonly string[] = [], tenantId?: string): Actor {
  return {
    id,
    type: 'user',
    roles: [...roles],
    attrs: {},
    ...(tenantId === undefined ? {} : { tenantId }),
  } as Actor
}

/** A row as the tests read it. */
export interface Row {
  readonly [column: string]: unknown
  save(): Promise<unknown>
  delete(): Promise<void>
  forceDelete(): Promise<void>
  restore(): Promise<unknown>
}

/** The model-class members the tests use (the registry types are the app's, not ours). */
export interface TestModel {
  readonly table: string
  forceCreate(input: Readonly<Record<string, unknown>>): Promise<Row>
  find(key: unknown): Promise<Row | undefined>
  withTrashed(): { find(key: unknown): Promise<Row | undefined> }
  query(): TestQuery
}

/** The query members the tests use. */
export interface TestQuery {
  whereHas(name: string, constrain: (query: never) => void): TestQuery
  orderBy(column: string, direction: 'asc' | 'desc'): TestQuery
  get(): Promise<Row[]>
}

type UntypedModel = (table: string, options?: Readonly<Record<string, unknown>>) => TestModel

const untyped = Model as unknown as UntypedModel

/** The app's own `Tag` model, as an app would write it. */
export const Tag: TestModel = untyped('tags')

type ModelBaseShape = new () => { belongsToMany(...args: readonly unknown[]): unknown }

/** `posts`, with the one-line relation the query helpers use. */
export const Post: TestModel = (() => {
  const Base = untyped('posts') as unknown as ModelBaseShape
  class PostModel extends Base {
    /** An app-level rule the tags package must honour once the class is registered. */
    static globalScopes = {
      hideArchived: (query: { where(column: string, operator: string, value: unknown): unknown }) =>
        query.where('title', '!=', 'archived'),
    }
    tags(): unknown {
      return this.belongsToMany(Tag, 'post_tag')
    }
  }
  return PostModel as unknown as TestModel
})()

/** `projects` (UUID ids). */
export const Project: TestModel = untyped('projects')

/** `countries` (global in the tenancy variant). */
export const Country: TestModel = untyped('countries')

function has(user: AuthUser | null, role: string): boolean {
  return user !== null && (user as Actor).roles.includes(role)
}

/** Posts: admins see and change everything; owners see theirs and change them unless `readonly`. */
export const postPolicy: Policy<Row> = {
  view(user, post) {
    return has(user, 'admin') || (user !== null && post['owner_id'] === String(user.id))
  },
  update(user, post) {
    return (
      has(user, 'admin') ||
      (user !== null && post['owner_id'] === String(user.id) && !has(user, 'readonly'))
    )
  },
}

/** Projects and countries: every signed-in user. */
export const openPolicy: Policy<Row> = {
  view: (user) => user !== null,
  update: (user) => user !== null,
}

/** Tags: signed-in users list and view (except `secret` tags, admins only); editors create; admins change. */
export const tagPolicy: Policy<{ readonly type: string | null }> = {
  viewAny: (user) => user !== null,
  view: (user, tag) => user !== null && (tag.type !== 'secret' || has(user, 'admin')),
  create: (user) => has(user, 'editor') || has(user, 'admin'),
  update: (user) => has(user, 'admin'),
  delete: (user) => has(user, 'admin'),
}

const APP_TABLES = (
  tenancy: boolean,
): string => `import { migration } from '@strutvane/framework/schema'
export default migration({
  up(schema) {
    schema.create('posts', (t) => {
      t.id()
${tenancy ? '      t.tenant()\n' : ''}      t.string('title')
      t.string('owner_id').nullable()
      t.timestamps()
      t.softDeletes()
    })
    schema.create('projects', (t) => {
      t.uuid('id').primary()
${tenancy ? '      t.tenant()\n' : ''}      t.string('name')
    })
    schema.create('countries', (t) => {
      t.id()
      t.string('name')
    }${tenancy ? ', { global: true }' : ''})
  },
  down(schema) {
    schema.dropIfExists('countries')
    schema.dropIfExists('projects')
    schema.dropIfExists('posts')
  },
})
`

type Replay = Awaited<ReturnType<typeof replayInSandbox>>
const replays = new Map<boolean, Promise<Replay>>()

/** The replayed migrations for a variant (the sandbox runs once per variant per file). */
function replayFor(tenancy: boolean): Promise<Replay> {
  let found = replays.get(tenancy)
  if (found === undefined) {
    found = (async () => {
      const dir = mkdtempSync(join(tmpdir(), 'tags-migrations-'))
      writeFileSync(join(dir, '2026_01_01_000000_create_app_tables.ts'), APP_TABLES(tenancy))
      writeFileSync(join(dir, MIGRATION_FILE_NAME), migrationSource(tenancy))
      const pivots = [
        { table: 'posts', pivot: 'post_tag', foreignKey: 'post_id', keyKind: 'id' },
        { table: 'projects', pivot: 'project_tag', foreignKey: 'project_id', keyKind: 'uuid' },
        { table: 'countries', pivot: 'country_tag', foreignKey: 'country_id', keyKind: 'id' },
      ] as const
      for (const [index, spec] of pivots.entries())
        writeFileSync(
          join(dir, `2026_12_14_00000${index}_create_${spec.pivot}_table.ts`),
          pivotMigrationSource({ ...spec, tenancy }),
        )
      try {
        // 60 s instead of the default 10 s: on a loaded machine (a shared laptop, a busy CI runner)
        // the sandbox child alone can take longer than 10 s to start, which failed whole suites.
        return await replayInSandbox(dir, { timeoutMs: 60_000 })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })()
    replays.set(tenancy, found)
  }
  return found
}

/** Database engines the suites run on. */
export type EngineName = 'sqlite' | 'pglite'

/** Options for {@link tagsApp}. */
export interface TagsAppOptions {
  readonly engine?: EngineName
  readonly tenancy?: boolean
  /** `config/tags.ts`; default makes posts, projects and countries taggable. `null`: none at all. */
  readonly settings?: Readonly<Record<string, unknown>> | null
  /** Policies registered explicitly (default: Post, Project, Country, Tag above). */
  readonly policies?: Readonly<Record<string, Policy<never>>>
  /** Skip creating the tables. */
  readonly tables?: boolean
  /** Run as a non-owner role after migrating (PostgreSQL: row-level security applies). */
  readonly runtimeRole?: boolean
}

/** What {@link tagsApp} returns. */
export interface TagsApp {
  readonly app: Application
  readonly logger: MemoryLogger
  readonly clock: StepClock
  readonly connection: Connection
  readonly basePath: string
  /** Call the app's API as `actor` (anonymous by default). */
  call(
    method: string,
    path: string,
    init?: {
      readonly actor?: Actor | null
      readonly body?: unknown
      readonly raw?: string
      readonly headers?: Record<string, string>
    },
  ): Promise<Response>
  /** Call and parse JSON. */
  json(
    method: string,
    path: string,
    init?: { readonly actor?: Actor | null; readonly body?: unknown },
  ): Promise<{ status: number; body: Record<string, unknown> }>
  /** Run `work` inside the app, in `tenant` when given, with the app's tag service. */
  as<T>(tenant: string | undefined, work: (service: TagService) => Promise<T>): Promise<T>
  /** Run raw SQL as the connection's role, outside any tenant (test inspection). */
  raw(statement: ReturnType<typeof sql>): Promise<Record<string, unknown>[]>
}

const DEFAULT_SETTINGS = { models: { posts: {}, projects: {}, countries: {} } }

/** A real Application with the tags provider, booted (APP_ENV=testing). */
export async function tagsApp(options: TagsAppOptions = {}): Promise<TagsApp> {
  const tenancy = options.tenancy ?? false
  const engine = options.engine ?? 'sqlite'
  const basePath = tempDir('tags-app-')
  mkdirSync(join(basePath, 'storage', 'framework'), { recursive: true })
  mkdirSync(join(basePath, 'storage', 'logs'), { recursive: true })
  const replay = await replayFor(tenancy)
  const connection =
    engine === 'sqlite'
      ? new Connection(sqliteDriver(':memory:'))
      : new Connection(pgliteDriver(await PGlite.create()))
  cleanups.push(() => connection.close())
  if (options.tables !== false) await runMigrations(connection, replay)
  if (options.runtimeRole === true && engine === 'pglite') {
    await runWithoutTenant('test setup', async () => {
      await connection.run(sql`CREATE ROLE app_runtime NOLOGIN`)
      await connection.run(sql`GRANT USAGE ON SCHEMA public TO app_runtime`)
      await connection.run(
        sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(
        sql`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(sql`SET ROLE app_runtime`)
    })
  }
  registerSchema({
    version: 1,
    tables:
      options.tables === false
        ? {}
        : Object.fromEntries(replay.state.tables.map((table) => [table.name, table])),
  })
  const policies = options.policies ?? {
    Post: postPolicy,
    Project: openPolicy,
    Country: openPolicy,
    Tag: tagPolicy,
  }
  class TestProvider extends ServiceProvider {
    override boot(app: Application): void {
      // The auth package's job in a real app: the actor's tenant becomes the request's tenant.
      app.make(HooksToken).on(
        HTTP_HOOKS.request,
        (payload) => {
          const p = payload as HttpRequestHookPayload
          const tenantId = (p.actor as { tenantId?: string } | null)?.tenantId
          if (tenantId === undefined) return undefined
          return { ...p, tenant: { id: tenantId } } as HttpRequestHookPayload
        },
        { name: 'test.tenant' },
      )
      const registry = app.make(PolicyRegistryToken)
      for (const [name, policy] of Object.entries(policies)) registry.register({ name }, policy)
    }
  }
  const settings = options.settings === undefined ? DEFAULT_SETTINGS : options.settings
  const app = Application.configure({
    basePath,
    env: { APP_ENV: 'testing', APP_KEY, APP_URL: 'http://localhost' },
  })
    .withConfig({
      app: defineConfig(() => ({
        name: 'tags',
        env: 'testing',
        debug: false,
        url: 'http://localhost',
        key: APP_KEY,
      })),
      tenancy: defineConfig(() => ({ enabled: tenancy, column: 'tenant_id' })),
      ...(settings === null ? {} : { tags: defineConfig(() => settings) }),
    })
    .withProviders([TagsServiceProvider, TestProvider])
    .create()
  const logger = new MemoryLogger()
  const clock = new StepClock()
  app.container.value(LoggerToken, logger)
  app.container.value(ClockToken, clock)
  app.container.value(DatabaseConnectionToken, connection)
  await app.boot()
  cleanups.push(async () => {
    await app.shutdown()
  })
  const call: TagsApp['call'] = (method, path, init = {}) => {
    const { actor: who = null, body, raw } = init
    const text = raw ?? (body === undefined ? undefined : JSON.stringify(body))
    return app.handle(
      new Request(`http://localhost${path}`, {
        method,
        ...(text === undefined
          ? {}
          : { body: text, headers: { 'content-type': 'application/json', ...init.headers } }),
      }),
      { testing: { withoutCsrf: true, ...(who === null ? {} : { actor: who }) } },
    )
  }
  return {
    app,
    logger,
    clock,
    connection,
    basePath,
    call,
    async json(method, path, init) {
      const response = await call(method, path, init)
      const text = await response.text()
      return {
        status: response.status,
        body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
      }
    },
    as(tenant, work) {
      return app.run(() =>
        tenant === undefined ? work(tags()) : runWithTenant(tenant, () => work(tags())),
      )
    },
    async raw(statement) {
      const result = await runWithoutTenant('test inspection', () =>
        connection.run(unsafeRaw('test inspection', statement)),
      )
      return result.rows.map((row) => ({ ...row }))
    },
  }
}

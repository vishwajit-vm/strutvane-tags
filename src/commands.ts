/**
 * `node strut tags:pivot <table>`: write the pivot migration that makes a table taggable (RFC §7),
 * the way `queue:table` writes the queue tables.
 *
 * It reads the app's schema snapshot (so `node strut migrate` must have created the table), takes
 * the parent's key type (`foreignId` for `t.id()`, `foreignUuid` for a UUID key) and the tenant
 * column from the `tags` table itself (so the pivot matches what `install:tags` chose), and writes
 * `database/migrations/<now>_create_<pivot>_table.ts`. It never overwrites a file, and does
 * nothing when a `create_<pivot>_table` migration already exists, so running it twice is safe.
 *
 * @module
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AnyCommand } from '@strutvane/framework/console'
import { defineCommand } from '@strutvane/framework/console'
import { TagsError } from './errors.ts'
import { pivotMigrationSource } from './install/stubs.ts'
import { isInternalTable, pivotFor, TABLE_NAME, TAGS_TABLE } from './names.ts'
import { type ColumnFacts, rowModel, tagModel } from './orm.ts'
import type { TagsSettings } from './settings.ts'

/**
 * What the command needs from the app.
 *
 * @example
 * pivotCommand({ basePath: app.basePath, settings, now: () => clock.now(), run: (work) => app.run(work) })
 */
export interface PivotCommandOptions {
  readonly basePath: string
  readonly settings: () => TagsSettings
  readonly now: () => number
  /** Runs `work` inside the app's scope (its connection and schema). */
  readonly run: <T>(work: () => Promise<T>) => Promise<T>
}

/**
 * The `tags:pivot` command.
 *
 * @example
 * app.addCommand(pivotCommand({ basePath: app.basePath, settings: () => settings, now: Date.now, run: (work) => app.run(work) }))
 */
export function pivotCommand(options: PivotCommandOptions): AnyCommand {
  return defineCommand({
    name: 'tags:pivot',
    description: 'Write the pivot migration that makes a table taggable',
    details:
      'Reads the table from the schema (run node strut migrate first), writes database/migrations/<now>_create_<pivot>_table.ts, and prints the config line and the model relation to add.',
    args: { table: { required: true, description: 'The table to tag, such as posts' } },
    flags: {
      pivot: { type: 'string', description: 'The pivot table name (default: post_tag style)' },
    },
    examples: ['node strut tags:pivot posts', 'node strut tags:pivot deals --pivot=deal_labels'],
    async run(ctx) {
      const table = ctx.args.table
      if (typeof table !== 'string' || !TABLE_NAME.test(table) || table === TAGS_TABLE)
        throw usage('<table> must be a table name other than tags (lowercase, digits, _)')
      if (isInternalTable(table))
        throw usage(`${table} is a framework or identity table; its own package owns it.`)
      const configured = Object.hasOwn(options.settings().models, table)
        ? options.settings().models[table]
        : undefined
      const flag = ctx.flags.pivot
      if (flag !== undefined && (typeof flag !== 'string' || !TABLE_NAME.test(flag)))
        throw usage('--pivot must be a table name (lowercase, digits, _)')
      const pivot = flag ?? configured?.pivot ?? pivotFor(table).pivot
      const foreignKey = configured?.foreignKey ?? pivotFor(table).foreignKey
      if (pivot === TAGS_TABLE || pivot === table)
        throw usage('--pivot must name a table of its own')
      const facts = await options.run(async () => ({
        parent: columnsOf(table),
        tags: columnsOf(TAGS_TABLE),
      }))
      if (facts.tags === undefined)
        throw usage(
          'The tags table is not in the schema: run node strut install:tags, then node strut migrate.',
        )
      if (facts.parent === undefined)
        throw usage(
          `The table ${table} is not in the schema: create it and run node strut migrate first.`,
        )
      const key = facts.parent.get('id')?.kind
      if (key !== 'id' && key !== 'uuid')
        throw usage(
          `${table} needs an id primary key (t.id() or t.uuid('id').primary()) to be tagged.`,
        )
      const tenant = [...facts.tags.entries()].find(([, column]) => column.tenant === true)?.[0]
      const folder = join(options.basePath, 'database', 'migrations')
      await mkdir(folder, { recursive: true })
      const suffix = `_create_${pivot}_table.ts`
      const existing = (await readdir(folder)).find((file) => file.endsWith(suffix))
      if (existing !== undefined) {
        ctx.out.info(`database/migrations/${existing} exists; kept as it is.`)
        return { data: { written: false, file: existing } }
      }
      const file = `${stamp(options.now())}${suffix}`
      const source = pivotMigrationSource({
        table,
        pivot,
        foreignKey,
        keyKind: key,
        tenancy: tenant !== undefined,
        ...(tenant === undefined ? {} : { tenantColumn: tenant }),
      })
      await writeFile(join(folder, file), source, { flag: 'wx' })
      ctx.out.success(`Wrote database/migrations/${file}. Run node strut migrate.`)
      if (configured === undefined)
        ctx.out.info(
          `Add ${table}: {}${flag === undefined ? '' : ` (with pivot: '${pivot}')`} under models in config/tags.ts.`,
        )
      ctx.out.info(
        `For withAnyTags / withAllTags, add to the ${table} model: tags() { return this.belongsToMany(Tag, '${pivot}') }`,
      )
      return { data: { written: true, file } }
    },
  })
}

function columnsOf(table: string): ReadonlyMap<string, ColumnFacts> | undefined {
  try {
    return (table === TAGS_TABLE ? tagModel() : rowModel(table)).info().columns
  } catch {
    return undefined
  }
}

/** `YYYY_MM_DD_HHMMSS` in UTC, the framework's migration file prefix. */
function stamp(ms: number): string {
  const date = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}_${two(date.getUTCMonth() + 1)}_${two(date.getUTCDate())}_${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`
}

function usage(message: string): TagsError {
  return new TagsError('tags_invalid_config', {
    message,
    hint: 'See node strut tags:pivot --help.',
  })
}

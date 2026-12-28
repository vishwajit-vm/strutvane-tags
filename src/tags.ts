/**
 * `tags()`: the current app's {@link TagService}, for app code.
 *
 * @module
 */
import { app } from '@strutvane/framework'
import { TagsError } from './errors.ts'
import type { TagService } from './service.ts'
import { TagServiceToken } from './tokens.ts'

/**
 * The tag service of the running app.
 *
 * @throws TagsError `tags_not_installed` when `TagsServiceProvider` isn't listed in
 * `bootstrap/providers.ts`
 * @example
 * await tags().attach(post, ['Security'], { type: 'topic' })
 */
export function tags(): TagService {
  const container = app().container
  if (!container.has(TagServiceToken)) throw new TagsError('tags_not_installed')
  return container.make(TagServiceToken)
}

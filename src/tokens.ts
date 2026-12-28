/**
 * The container token the provider binds, in its own module so `tags()` and the provider can both
 * use it without importing each other.
 *
 * @module
 */
import { type Token, token } from '@strutvane/framework/core'
import type { TagService } from './service.ts'

/**
 * The running app's tag service (bound when the provider registers).
 *
 * @example
 * await app.make(TagServiceToken).attach(post, ['News'])
 */
export const TagServiceToken: Token<TagService> = token<TagService>('strutvane.tags.service')

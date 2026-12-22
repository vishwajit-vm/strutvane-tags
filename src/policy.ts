/**
 * Who may do what with tags: the app's policies decide, through the framework's `PolicyRegistry`,
 * and every doubt denies (blueprint §5.2; ADR-0008's spirit: only a literal `true` allows).
 *
 * - **Tags:** the policy target `Tag` (`app/policies/tag.policy.ts`, or
 *   `registry.register({ name: 'Tag' }, policy)`) with `viewAny`, `view`, `create`, `update` and
 *   `delete`. No policy, no such method, an error or any answer but `true` denies.
 * - **A record's tags:** `view` (to read them) and `update` (to change them) on the record, under
 *   its own model's policy.
 *
 * @module
 */
import type { AuthUser, PolicyRegistry, PolicyTarget } from '@strutvane/framework'
import type { TagDraft, TagGuard, TagView } from './service.ts'

/** The policy target for tags. */
export const TAG_TARGET: PolicyTarget = Object.freeze({ name: 'Tag' })

/** The abilities on tags. */
export type TagAbility = 'viewAny' | 'view' | 'create' | 'update' | 'delete'

/**
 * May `user` do `ability` (to `tag`, when given: a stored tag, or for `create` the would-be tag)?
 * Errors deny.
 *
 * @example
 * await mayTag(registry, 'create', ctx.user)
 */
export async function mayTag(
  registry: PolicyRegistry,
  ability: TagAbility,
  user: AuthUser | null,
  tag?: TagView | TagDraft,
): Promise<boolean> {
  try {
    const answer =
      tag === undefined
        ? await registry.allows(TAG_TARGET, ability, user)
        : await registry.allows(TAG_TARGET, ability, user, tag)
    return answer === true
  } catch {
    return false
  }
}

/**
 * May `user` do `ability` (`view`, `update`) to `record` of the model named `modelName`? No policy,
 * no such method, or an error denies.
 *
 * @example
 * await mayRecord(registry, 'Post', 'update', ctx.user, post)
 */
export async function mayRecord(
  registry: PolicyRegistry,
  modelName: string,
  ability: 'view' | 'update',
  user: AuthUser | null,
  record: object,
): Promise<boolean> {
  try {
    return (await registry.allows({ name: modelName }, ability, user, record)) === true
  } catch {
    return false
  }
}

/**
 * The guard for one request: tags are visible when the `Tag` policy's `view` says so (asked once
 * per tag), and a new tag may be created when its `create` says so for that tag (asked once per
 * type and slug).
 *
 * @example
 * const guard = policyGuard(registry, ctx.user)
 */
export function policyGuard(registry: PolicyRegistry, user: AuthUser | null): TagGuard {
  const seen = new Map<number, Promise<boolean>>()
  const creates = new Map<string, Promise<boolean>>()
  return {
    visible(tag) {
      let answer = seen.get(tag.id)
      if (answer === undefined) {
        answer = mayTag(registry, 'view', user, tag)
        seen.set(tag.id, answer)
      }
      return answer
    },
    mayCreate(draft) {
      const key = `${draft.type ?? ''}\u0000${draft.slug}`
      let answer = creates.get(key)
      if (answer === undefined) {
        answer = mayTag(registry, 'create', user, draft)
        creates.set(key, answer)
      }
      return answer
    },
  }
}

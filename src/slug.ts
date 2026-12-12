/**
 * Tag names and slugs: the one normalisation every tag goes through (RFC §4).
 *
 * A tag is found by its slug, and the slug is unique per tenant and type, so two names that look
 * the same to a person must give the same slug, and two names that only *look* alike must never
 * pass as one another. The rules, in order:
 *
 * 1. **NFKC**, so compatibility forms fold: full-width `ＡＢＣ` → `ABC`, ligatures `ﬁ` → `fi`,
 *    superscripts `²` → `2`.
 * 2. **Lower case** (locale-independent `toLowerCase`, then NFKC again), and the Greek final
 *    sigma `ς` as `σ`.
 * 3. **Invisible characters removed** (Unicode's default-ignorable code points: zero-width
 *    spaces and joiners, soft hyphens, bidirectional controls, variation selectors).
 * 4. **Accents folded on Latin letters only** (`café` → `cafe`, the way URL slugs are usually
 *    written). Marks on other scripts carry meaning (`й` is not `и`, Devanagari vowel signs are
 *    letters' parts), so they are kept; a mark with no letter before it is dropped.
 * 5. **Separators:** every run of characters that are not letters, digits or kept marks becomes
 *    one `-`; leading and trailing `-` go. Punctuation, symbols and emoji are separators.
 * 6. **One script** (UTS #39 "highly restrictive"): the letters of a slug come from a single
 *    script, or from Latin with Han, Hiragana and Katakana (Japanese), Han and Bopomofo (Chinese)
 *    or Han and Hangul (Korean). `pаypal` with a Cyrillic `а` is refused (`mixed_scripts`), not
 *    stored as a second "paypal". An app may also allow only some scripts (`scripts` in
 *    `config/tags.ts`).
 *
 * Non-Latin tags keep their own letters (`работа`, `日本語`, `हिंदी`): an ASCII-only slug would
 * turn every one of them into the same empty slug. What stays possible, and is documented as a
 * residual risk, is a name written entirely in another script that happens to look like a Latin
 * word (`аре`, all Cyrillic): it is a different tag with a different slug, in the tenant of the
 * person who made it. Apps that want Latin only say `scripts: ['Latin']`.
 *
 * Names keep their letters as typed (NFC, trimmed, inner whitespace collapsed), but control,
 * format, private-use, unassigned and lone-surrogate code points are refused: a name is shown to
 * other people, and those characters reorder or hide text (`Trojan Source`). The zero-width
 * joiner and non-joiner are allowed, because Indic, Persian and emoji text needs them.
 *
 * @module
 */

/** The longest name, in code points (after normalisation). */
export const MAX_NAME_LENGTH = 100

/** The longest slug, in code points. NFKC can expand a name (`ﷺ` is 18 letters), so it is checked too. */
export const MAX_SLUG_LENGTH = 150

/** Why a name or slug was refused. */
export type SlugIssue =
  | 'empty'
  | 'too_long'
  | 'invalid_characters'
  | 'no_letters'
  | 'mixed_scripts'
  | 'script_not_allowed'
  | 'not_normalized'

/** The outcome of {@link normalizeName}, {@link slugFor} and {@link checkSlug}. */
export type SlugResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly issue: SlugIssue }

/**
 * The scripts a slug's letters are sorted into. A letter of a script not listed here counts as
 * `Other` (one more script), so it can't be mixed with a listed one.
 */
export const KNOWN_SCRIPTS: readonly string[] = Object.freeze([
  'Latin',
  'Greek',
  'Cyrillic',
  'Armenian',
  'Georgian',
  'Cherokee',
  'Hebrew',
  'Arabic',
  'Syriac',
  'Thaana',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Thai',
  'Lao',
  'Tibetan',
  'Myanmar',
  'Khmer',
  'Mongolian',
  'Ethiopic',
  'Hangul',
  'Hiragana',
  'Katakana',
  'Bopomofo',
  'Han',
])

const SCRIPT_TESTS: readonly (readonly [string, RegExp])[] = KNOWN_SCRIPTS.map((name) => [
  name,
  new RegExp(`^\\p{Script=${name}}$`, 'u'),
])

/** The script combinations UTS #39 "highly restrictive" allows besides a single script. */
const ALLOWED_MIXES: readonly ReadonlySet<string>[] = [
  new Set(['Latin', 'Han', 'Hiragana', 'Katakana']),
  new Set(['Latin', 'Han', 'Bopomofo']),
  new Set(['Latin', 'Han', 'Hangul']),
]

const NEUTRAL = /^[\p{Script=Common}\p{Script=Inherited}]$/u
const LATIN = /^\p{Script=Latin}$/u
const MARK = /^\p{M}$/u
const DIGIT = /^\p{N}$/u
const WORD_CHAR = /^[\p{L}\p{N}]$/u
const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu
/** Refused in names: controls, format characters (except ZWNJ/ZWJ), private use, unassigned, surrogates. */
const BAD_NAME_CHAR = /[\p{Cc}\p{Co}\p{Cn}\p{Cs}]|(?![‌‍])\p{Cf}/u
/** A normalised slug: words of letters, digits and marks, joined by single hyphens. */
const SLUG_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:-[\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*$/u

/**
 * A tag name as stored: NFC, trimmed, inner whitespace collapsed to one space, 1 to
 * {@link MAX_NAME_LENGTH} code points, without control, format (except ZWNJ/ZWJ), private-use,
 * unassigned or lone-surrogate code points.
 *
 * @example
 * normalizeName('  Release   notes ') // { ok: true, value: 'Release notes' }
 * normalizeName('a‮b') // { ok: false, issue: 'invalid_characters' }
 */
export function normalizeName(raw: string): SlugResult {
  if (BAD_NAME_CHAR.test(raw.replace(/[\t\n\r]/g, ' '))) return fail('invalid_characters')
  const name = raw.normalize('NFC').trim().replace(/\s+/gu, ' ')
  if (name === '') return fail('empty')
  if (codePoints(name) > MAX_NAME_LENGTH) return fail('too_long')
  return { ok: true, value: name }
}

/**
 * The slug for a (normalised or raw) name, by the rules in the module docs. `scripts` limits the
 * scripts a slug may use (`undefined`: any one script).
 *
 * @example
 * slugFor('Crème Brûlée!') // { ok: true, value: 'creme-brulee' }
 * slugFor('ＰａｙＰａｌ') // { ok: true, value: 'paypal' }
 * slugFor('pаypal') // { ok: false, issue: 'mixed_scripts' } (a Cyrillic а)
 * slugFor('Работа') // { ok: true, value: 'работа' }
 */
export function slugFor(name: string, scripts?: readonly string[]): SlugResult {
  const lowered = name.normalize('NFKC').toLowerCase().normalize('NFKC').replace(/ς/g, 'σ')
  const visible = lowered.replace(IGNORABLE, '').normalize('NFD')
  let out = ''
  let previous: 'latin' | 'word' | 'separator' = 'separator'
  for (const char of visible) {
    if (MARK.test(char)) {
      // A mark on a Latin letter is an accent to fold; on another script it is part of the
      // letter; with no letter before it, it is dropped.
      if (previous === 'word') out += char
      continue
    }
    if (WORD_CHAR.test(char)) {
      out += char
      // Digits fold like Latin letters: a mark on a digit never carries meaning.
      previous = LATIN.test(char) || DIGIT.test(char) ? 'latin' : 'word'
      continue
    }
    if (previous !== 'separator') out += '-'
    previous = 'separator'
  }
  const slug = out.replace(/-+$/u, '').normalize('NFC')
  if (slug === '') return fail('no_letters')
  if (codePoints(slug) > MAX_SLUG_LENGTH) return fail('too_long')
  const script = scriptIssue(slug, scripts)
  return script === undefined ? { ok: true, value: slug } : fail(script)
}

/**
 * Check a slug a client sent: it must already be in normal form (its own slug), so two spellings
 * of one slug can never both be stored.
 *
 * @example
 * checkSlug('release-notes') // { ok: true, value: 'release-notes' }
 * checkSlug('Release-Notes') // { ok: false, issue: 'not_normalized' }
 */
export function checkSlug(slug: string, scripts?: readonly string[]): SlugResult {
  if (slug === '') return fail('empty')
  if (codePoints(slug) > MAX_SLUG_LENGTH) return fail('too_long')
  const normal = slugFor(slug, scripts)
  if (!normal.ok) return normal
  if (normal.value !== slug || !SLUG_SHAPE.test(slug)) return fail('not_normalized')
  return normal
}

/**
 * The scripts of a slug's letters (`Common` and `Inherited` characters, such as digits, don't
 * count; a letter of an unlisted script is `Other`).
 *
 * @example
 * scriptsOf('東京-tokyo') // Set { 'Han', 'Latin' }
 */
export function scriptsOf(text: string): ReadonlySet<string> {
  const found = new Set<string>()
  for (const char of text) {
    if (!WORD_CHAR.test(char) && !MARK.test(char)) continue
    if (NEUTRAL.test(char)) continue
    found.add(SCRIPT_TESTS.find(([, test]) => test.test(char))?.[0] ?? 'Other')
  }
  return found
}

function scriptIssue(slug: string, allowed: readonly string[] | undefined): SlugIssue | undefined {
  const found = scriptsOf(slug)
  if (allowed !== undefined && [...found].some((script) => !allowed.includes(script)))
    return 'script_not_allowed'
  if (found.size <= 1) return undefined
  return ALLOWED_MIXES.some((mix) => [...found].every((script) => mix.has(script)))
    ? undefined
    : 'mixed_scripts'
}

function codePoints(text: string): number {
  let count = 0
  for (const _ of text) count++
  return count
}

function fail(issue: SlugIssue): SlugResult {
  return { ok: false, issue }
}

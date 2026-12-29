/**
 * The name and slug rules (RFC §4), with fixed cases for each rule and property tests (fast-check)
 * that fuzz the normaliser: whatever comes in, a slug is in normal form, idempotent, bounded and
 * made of single-script words joined by single hyphens.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  checkSlug,
  MAX_NAME_LENGTH,
  MAX_SLUG_LENGTH,
  normalizeName,
  scriptsOf,
  slugFor,
} from '../src/slug.ts'

const slug = (name: string, scripts?: readonly string[]): string => {
  const result = slugFor(name, scripts)
  return result.ok ? result.value : `!${result.issue}`
}

describe('slugFor', () => {
  it.each([
    ['Crème Brûlée: the 10 best!', 'creme-brulee-the-10-best'],
    ['ＰａｙＰａｌ', 'paypal'],
    ['ﬁnance', 'finance'],
    ['x²', 'x2'],
    ['  --Release   Notes--  ', 'release-notes'],
    ['İstanbul', 'istanbul'],
    ['Straße', 'straße'],
    ['ΟΔΟΣ', 'οδοσ'],
    ['οδός', 'οδόσ'],
    ['Работа', 'работа'],
    ['мой', 'мой'],
    ['हिंदी समाचार', 'हिंदी-समाचार'],
    ['東京 tokyo', '東京-tokyo'],
    ['ひらがな カタカナ 漢字', 'ひらがな-カタカナ-漢字'],
    ['서울 seoul', '서울-seoul'],
    ['a​b', 'ab'],
    ['a­b', 'ab'],
    ['a‮b', 'ab'],
    ['x́́́', 'x'],
    ['1́', '1'],
    ['́a', 'a'],
    ["x'); DROP TABLE tags; --", 'x-drop-table-tags'],
    ['../../etc/passwd', 'etc-passwd'],
  ])('%s → %s', (name, expected) => {
    expect(slug(name)).toBe(expected)
  })

  it.each([
    ['pаypal', '!mixed_scripts'], // Cyrillic а in a Latin word
    ['αpple', '!mixed_scripts'], // Greek α
    ['раураl', '!mixed_scripts'],
    ['日本 русский', '!mixed_scripts'],
    ['👩‍💻', '!no_letters'],
    ['---', '!no_letters'],
    ['', '!no_letters'],
    ['ﷺ'.repeat(9), '!too_long'],
  ])('%s is refused (%s)', (name, expected) => {
    expect(slug(name)).toBe(expected)
  })

  it('limits scripts when the app says so', () => {
    expect(slug('Работа', ['Latin'])).toBe('!script_not_allowed')
    expect(slug('work 42', ['Latin'])).toBe('work-42')
    expect(slug('東京', ['Han'])).toBe('東京')
  })

  it('sorts letters into scripts, ignoring digits and marks', () => {
    expect([...scriptsOf('東京-tokyo-42')].sort()).toEqual(['Han', 'Latin'])
    expect([...scriptsOf('123')]).toEqual([])
    expect([...scriptsOf('ꦗꦮ')]).toEqual(['Other'])
  })

  it('is idempotent and always in normal form (fuzzed)', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 60 }), (text) => {
        const result = slugFor(text)
        if (!result.ok) return
        expect(slugFor(result.value)).toEqual(result)
        expect(checkSlug(result.value)).toEqual(result)
        expect(result.value).not.toMatch(/--|^-|-$|\s/u)
        expect([...result.value].length).toBeLessThanOrEqual(MAX_SLUG_LENGTH)
        expect(result.value).toBe(result.value.normalize('NFC'))
        expect(result.value).toBe(result.value.toLowerCase())
      }),
      { numRuns: 2000 },
    )
  })

  it('never lets a mixed Latin/Cyrillic/Greek word through (fuzzed)', async () => {
    const latin = fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split(''))
    const lookalike = fc.constantFrom(...'аеорсухіјѕԁԛԝαοερτυν'.split(''))
    await fc.assert(
      fc.property(
        fc.array(latin, { minLength: 1, maxLength: 8 }),
        lookalike,
        fc.nat(8),
        (word, odd, at) => {
          const mixed = [...word.slice(0, at), odd, ...word.slice(at)].join('')
          expect(slugFor(mixed)).toEqual({ ok: false, issue: 'mixed_scripts' })
        },
      ),
      { numRuns: 500 },
    )
  })
})

describe('checkSlug', () => {
  it('accepts only slugs already in normal form', () => {
    expect(checkSlug('release-notes')).toEqual({ ok: true, value: 'release-notes' })
    expect(checkSlug('работа')).toEqual({ ok: true, value: 'работа' })
    for (const bad of ['Release', 'a--b', '-a', 'a-', 'a b', 'a_b', 'café', 'ａ'])
      expect([bad, checkSlug(bad).ok]).toEqual([bad, false])
    expect(checkSlug('')).toEqual({ ok: false, issue: 'empty' })
    expect(checkSlug('a'.repeat(MAX_SLUG_LENGTH + 1))).toEqual({ ok: false, issue: 'too_long' })
    expect(checkSlug('pаypal')).toEqual({ ok: false, issue: 'mixed_scripts' })
  })
})

describe('normalizeName', () => {
  it('keeps names as typed, normalised', () => {
    expect(normalizeName('  Release \t  Notes \n')).toEqual({ ok: true, value: 'Release Notes' })
    expect(normalizeName('é')).toEqual({ ok: true, value: 'é' })
    expect(normalizeName('👩‍💻 Dev')).toEqual({ ok: true, value: '👩‍💻 Dev' })
    expect(normalizeName('می‌خواهم')).toEqual({ ok: true, value: 'می‌خواهم' })
  })

  it.each([
    ['a‮b', 'invalid_characters'],
    ['a⁦b', 'invalid_characters'],
    ['a​b', 'invalid_characters'],
    ['a\u0000b', 'invalid_characters'],
    ['a\u0007b', 'invalid_characters'],
    ['ab', 'invalid_characters'],
    ['a\uD800b', 'invalid_characters'],
    ['a﻿b', 'invalid_characters'],
    ['   ', 'empty'],
    ['a'.repeat(MAX_NAME_LENGTH + 1), 'too_long'],
  ])('%j is refused (%s)', (name, issue) => {
    expect(normalizeName(name)).toEqual({ ok: false, issue })
  })

  it('is bounded and free of refused characters whatever comes in (fuzzed)', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 120 }), (text) => {
        const result = normalizeName(text)
        if (!result.ok) return
        expect([...result.value].length).toBeLessThanOrEqual(MAX_NAME_LENGTH)
        expect(result.value).not.toMatch(/[\p{Cc}\p{Cs}\p{Co}]|^\s|\s$|\s\s/u)
        expect(normalizeName(result.value)).toEqual(result)
      }),
      { numRuns: 2000 },
    )
  })
})

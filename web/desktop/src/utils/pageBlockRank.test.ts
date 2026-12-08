import { describe, expect, it } from 'vitest'
import { generatePageAppendRanks, generatePageBlockRank } from './pageBlockRank'
import { generateRankBetween, generateInitialRank, generateRankAfter } from './lexorank'

describe('retained Cloud Page block ordering', () => {
  it('keeps new LexoRank pages on the existing allocator', () => {
    const initial = generateInitialRank(), next = generateRankAfter(initial)
    for (const [before, after] of [[null, null], [null, initial], [initial, next], [next, null]] as const) {
      expect(generatePageBlockRank(before, after)).toBe(generateRankBetween(before, after))
    }
  })

  it.each([['a0', null], [null, 'a0'], ['a0', 'b0'], ['a0', 'a1'], ['a0', 'a00'],
    ['0|hzzzzz:', 'a0'], ['a0', 'a0!x']] as const)('inserts between retained bounds %s / %s', (before, after) => {
    const rank = generatePageBlockRank(before, after)
    expect(rank.length).toBeLessThanOrEqual(128)
    if (before !== null) { expect(before < rank).toBe(true); expect(before.localeCompare(rank)).toBeLessThan(0) }
    if (after !== null) { expect(rank < after).toBe(true); expect(rank.localeCompare(after)).toBeLessThan(0) }
  })

  it('supports repeated legacy insertions without rewriting retained positions', () => {
    const retained = ['a0', 'b0', 'c0'], ranks = [...retained]
    for (let index = 0; index < 150; index++) {
      const position = index % (ranks.length + 1)
      const rank = generatePageBlockRank(ranks[position - 1] ?? null, ranks[position] ?? null)
      ranks.splice(position, 0, rank)
    }
    expect(ranks.filter(rank => retained.includes(rank))).toEqual(retained)
    expect([...ranks].sort()).toEqual(ranks)
    expect([...ranks].sort((a, b) => a.localeCompare(b))).toEqual(ranks)
    expect(new Set(ranks).size).toBe(ranks.length)
  })

  it('appends after the authoritative legacy order in both comparators', () => {
    const persisted = ['Z0', 'a0']
    const added = generatePageAppendRanks(persisted, 3)
    expect(added).toHaveLength(3)
    for (const rank of added) {
      expect(persisted.every(before => before < rank && before.localeCompare(rank) < 0)).toBe(true)
    }
    expect([...added].sort()).toEqual(added)
    expect([...added].sort((left, right) => left.localeCompare(right))).toEqual(added)
  })

  it.each([['a0', 'a0'], ['b0', 'a0'], ['a', 'a!'], ['a'.repeat(129), null], ['bad\nrank', null]] as const)(
    'rejects unsupported bounds %s / %s without guessing a reorder', (before, after) => {
      expect(() => generatePageBlockRank(before, after)).toThrow('block order needs review')
    })
})

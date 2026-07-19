import { LexoRank } from 'lexorank'

export function generateInitialRank(): string {
  return LexoRank.middle().toString()
}

export function generateRankBetween(before: string | null, after: string | null): string {
  if (!before && !after) {
    return generateInitialRank()
  }
  if (!before) {
    return generateRankBefore(after!)
  }
  if (!after) {
    return generateRankAfter(before)
  }
  return LexoRank.parse(before).between(LexoRank.parse(after)).toString()
}

export function generateRankAfter(rank: string): string {
  return LexoRank.parse(rank).genNext().toString()
}

export function generateRankBefore(rank: string): string {
  return LexoRank.parse(rank).genPrev().toString()
}

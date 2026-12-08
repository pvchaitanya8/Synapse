import { generateRankBetween } from './lexorank'

const first = 33, last = 126, limit = 128
const unavailable = () => new Error('This block order needs review. Keep your work and refresh before inserting here.')

/** Older Cloud Pages contain opaque ranks such as a0, not LexoRank buckets.
 * Allocate a new bounded rank without rewriting any existing block or content.
 * Require agreement with both the Web comparator and persisted string order.
 */
export function generatePageBlockRank(before: string | null, after: string | null): string {
  const valid = (rank: string) => /^[!-~]{1,128}$/.test(rank)
  const fits = (rank: string) => valid(rank)
    && (before === null || (before < rank && before.localeCompare(rank) < 0))
    && (after === null || (rank < after && rank.localeCompare(after) < 0))
  if ((before !== null && !valid(before)) || (after !== null && !valid(after))
    || (before !== null && after !== null && !(before < after && before.localeCompare(after) < 0))) throw unavailable()
  try {
    const rank = generateRankBetween(before, after)
    if (fits(rank)) return rank
  } catch { /* The retained Cloud rank may predate LexoRank. */ }

  const lower = before ?? ''
  let upper = after, prefix = ''
  for (let index = 0; index < limit; index++) {
    const low = index < lower.length ? lower.charCodeAt(index) : first - 1
    const high = upper === null ? last + 1 : upper.charCodeAt(index)
    if (!Number.isFinite(high) || low > high) throw unavailable()
    if (low === high) { prefix += String.fromCharCode(low); continue }
    const start = Math.max(first, low + 1), end = Math.min(last, high - 1)
    // Prefer a midpoint, then check the bounded alphabet if collation differs.
    const midpoint = Math.floor((start + end) / 2)
    if (start <= end && fits(prefix + String.fromCharCode(midpoint))) return prefix + String.fromCharCode(midpoint)
    for (let code = start; code <= end; code++) {
      const candidate = prefix + String.fromCharCode(code)
      if (fits(candidate)) return candidate
    }
    if (low >= first) {
      prefix += String.fromCharCode(low)
      upper = null
    } else {
      const candidate = prefix + String.fromCharCode(high)
      if (fits(candidate)) return candidate
      throw unavailable()
    }
  }
  throw unavailable()
}

/** The preview carries the current persisted ranks, including legacy values
 * whose order can differ between PostgreSQL and the editor's collation.
 */
export function generatePageAppendRanks(persistedRanks: string[], count: number): string[] {
  let databaseTail = persistedRanks.at(-1) ?? null
  let editorTail = persistedRanks.reduce<string | null>((tail, rank) =>
    tail === null || tail.localeCompare(rank) < 0 ? rank : tail, null)
  const appended: string[] = []
  for (let index = 0; index < count; index++) {
    const anchors = new Set([databaseTail, editorTail, editorTail?.toLowerCase() ?? null])
    let found: string | null = null
    for (const anchor of anchors) {
      const rank = generatePageBlockRank(anchor, null)
      if ((databaseTail === null || databaseTail < rank) && (editorTail === null || editorTail.localeCompare(rank) < 0)) {
        found = rank
        break
      }
    }
    if (found === null) throw unavailable()
    appended.push(found)
    databaseTail = found
    editorTail = found
  }
  return appended
}

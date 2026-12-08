import type { Block } from '../types/workspace'

export function compareBlocksByPageAndRank(a: Block, b: Block): number {
  const pageCompare = a.page_id.localeCompare(b.page_id)
  return pageCompare === 0 ? a.ordering_index.localeCompare(b.ordering_index) : pageCompare
}

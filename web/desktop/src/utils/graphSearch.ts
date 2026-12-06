type SearchEntry = { title: string; kind: string }

export function createGraphSearchIndex<T extends { id: string; name: string }>(nodes: readonly T[], kind: (node: T) => string): ReadonlyMap<string, SearchEntry> {
  return new Map(nodes.map(node => [node.id, { title: node.name.toLocaleLowerCase(), kind: kind(node).toLocaleLowerCase() }]))
}

export function searchGraphEntities(index: ReadonlyMap<string, SearchEntry>, query: string): ReadonlySet<string> {
  const normalized = query.trim().toLocaleLowerCase()
  const matches = new Set<string>()
  for (const [id, entry] of index) {
    if (!normalized || entry.title.includes(normalized) || entry.kind.includes(normalized)) matches.add(id)
  }
  return matches
}

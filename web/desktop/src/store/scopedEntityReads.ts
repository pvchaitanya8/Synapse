/** Read responses own their request scope and the entity versions they started from. */
export class ScopedEntityReads {
  private versions = new Map<string, number>()
  private epoch = 0

  begin<T>(scope: string, readRows: () => readonly T[]): () => boolean {
    const version = (this.versions.get(scope) ?? 0) + 1
    this.versions.set(scope, version)
    const epoch = this.epoch
    const baseline = readRows()
    return () => {
      if (epoch !== this.epoch || version !== this.versions.get(scope)) return false
      const current = readRows()
      return current.length === baseline.length && current.every((row, index) => row === baseline[index])
    }
  }

  clear(): void {
    this.epoch++
    this.versions.clear()
  }
}

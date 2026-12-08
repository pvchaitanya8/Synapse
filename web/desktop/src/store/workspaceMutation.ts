import type { WorkspaceState } from './workspaceStore'
import { useAuthStore } from './authStore'
import { browserSessionGuard } from '../platform/browserSession'
import { isDesktop } from '../platform/runtime'
import { invoke } from '../platform/invoke'
import { compareBlocksByPageAndRank } from '../utils/blockOrder'

const collections = ['vaults', 'folders', 'pages', 'canvases', 'blocks', 'canvasNodes', 'canvasEdges'] as const
const selection = ['activeVaultId', 'activeFolderId', 'activePageId', 'activeCanvasId', 'activeView'] as const
type Collection = typeof collections[number]
type Row = WorkspaceState[Collection][number]
type RowChange = { collection: Collection; before: Row | null; after: Row | null; failed: boolean }
type Setter = (patch: Partial<WorkspaceState> | ((state: WorkspaceState) => Partial<WorkspaceState>)) => void
const versions = new WeakMap<Row, RowChange>()
const removals = new Map<string, RowChange>()
let sessionVersion = 0
let navigationVersion = 0

useAuthStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id || state.isAuthenticated !== previous.isAuthenticated || state.isLocked !== previous.isLocked) {
    sessionVersion++; removals.clear()
  }
})

export function noteWorkspaceNavigation() { navigationVersion++ }
export function workspaceNavigationGuard(): () => boolean {
  const version = navigationVersion
  return () => version === navigationVersion
}
export function workspaceSessionGuard(): () => void {
  const version = sessionVersion
  const browser = isDesktop() ? () => undefined : browserSessionGuard()
  return () => {
    browser()
    if (version !== sessionVersion) throw new Error('The workspace session changed.')
  }
}

function surviving(row: Row | null): Row | null {
  while (row) {
    const version = versions.get(row)
    if (!version?.failed) break
    row = version.before
  }
  return row
}

/** An inverse patch owns entity versions, never the complete private store snapshot. */
export class WorkspaceMutation {
  readonly before: WorkspaceState
  readonly guard = workspaceSessionGuard()
  private readonly navigation = navigationVersion
  private changes: RowChange[] = []
  private selected: Partial<WorkspaceState> = {}
  private applied = false
  private readonly get: () => WorkspaceState
  private readonly set: Setter

  constructor(get: () => WorkspaceState, set: Setter) {
    this.get = get; this.set = set
    this.before = get(); this.guard()
  }

  async invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
    this.guard()
    const result = await invoke<T>(command, args)
    this.guard()
    return result
  }

  apply(input: Partial<WorkspaceState> | ((state: WorkspaceState) => Partial<WorkspaceState>)): void {
    this.guard()
    if (this.applied) throw new Error('The workspace change was already submitted.')
    const current = this.get()
    const patch = typeof input === 'function' ? input(this.before) : input
    const next: Partial<WorkspaceState> = {}
    const changes: RowChange[] = []
    for (const collection of collections) {
      const proposed = patch[collection]
      if (!proposed || proposed === this.before[collection]) continue
      const before = new Map<string, Row>(this.before[collection].map(row => [row.id, row]))
      const after = new Map<string, Row>(proposed.map(row => [row.id, row]))
      const live = new Map<string, Row>(current[collection].map(row => [row.id, row]))
      for (const id of new Set([...before.keys(), ...after.keys()])) {
        if (before.get(id) === after.get(id)) continue
        if (live.get(id) !== before.get(id)) throw new Error('The item changed while preparing this edit. Review the latest version and try again.')
        changes.push({ collection, before: before.get(id) ?? null, after: after.get(id) ?? null, failed: false })
      }
      const edited = new Map(changes.filter(change => change.collection === collection).map(change => [(change.after ?? change.before)!.id, change.after]))
      if (edited.size) Object.assign(next, { [collection]: current[collection].flatMap(row => {
        if (!edited.has(row.id)) return [row]
        const replacement = edited.get(row.id)
        edited.delete(row.id)
        return replacement ? [replacement] : []
      }).concat([...edited.values()].filter((row): row is Row => row !== null)) })
    }
    if (next.blocks) next.blocks.sort(compareBlocksByPageAndRank)
    if (navigationVersion === this.navigation) for (const key of selection) {
      if (key in patch && patch[key] !== this.before[key]) Object.assign(this.selected, { [key]: patch[key] })
    }
    this.guard()
    this.changes = changes; this.applied = true
    for (const change of changes) {
      if (change.after) versions.set(change.after, change)
      else removals.set(`${change.collection}:${change.before!.id}`, change)
    }
    this.set({ ...next, ...this.selected })
  }

  finish(): void {
    this.guard()
    for (const change of this.changes) {
      if (change.after) versions.delete(change.after)
      else if (removals.get(`${change.collection}:${change.before!.id}`) === change) removals.delete(`${change.collection}:${change.before!.id}`)
    }
  }

  rollback(): void {
    for (const change of this.changes) change.failed = true
    try { this.guard() } catch { return }
    this.set(current => {
      const patch: Partial<WorkspaceState> = {}
      for (const collection of collections) {
        let rows: Row[] = current[collection]
        for (const change of this.changes.filter(value => value.collection === collection)) {
          const id = (change.after ?? change.before)!.id
          const live = rows.find(row => row.id === id)
          if (change.after ? live !== change.after : live !== undefined || removals.get(`${collection}:${id}`) !== change) continue
          const original = surviving(change.before)
          if (live) rows = original ? rows.map(row => row === live ? original : row) : rows.filter(row => row !== live)
          else if (original) {
            const oldIndex = this.before[collection].findIndex(row => row.id === id)
            const following = new Set(this.before[collection].slice(oldIndex + 1).map(row => row.id))
            let index = rows.findIndex(row => following.has(row.id))
            if (index < 0) {
              const preceding = new Set(this.before[collection].slice(0, oldIndex).map(row => row.id))
              index = rows.findLastIndex(row => preceding.has(row.id)) + 1
            }
            rows = [...rows.slice(0, index), original, ...rows.slice(index)]
          }
          if (removals.get(`${collection}:${id}`) === change) removals.delete(`${collection}:${id}`)
        }
        if (rows !== current[collection]) Object.assign(patch, { [collection]: rows })
      }
      if (patch.blocks) patch.blocks.sort(compareBlocksByPageAndRank)
      if (navigationVersion === this.navigation) for (const key of selection) {
        if (key in this.selected && current[key] === this.selected[key]) Object.assign(patch, { [key]: this.before[key] })
      }
      return patch
    })
  }
}

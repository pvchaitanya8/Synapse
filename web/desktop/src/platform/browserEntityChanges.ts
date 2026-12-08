import { createBrowserChangeFence } from './browserChangeFence'

const searchMutation = /^\/api\/v1\/(?:sync\/push\/?$|(?:vaults\/[^/]+\/)?(?:databank|pages|blocks|quests|quest-collections|captures|calendar|calendar-events|tags|entity-tags)(?:\/|$))/
const timeBlockMutation = /^\/api\/v1\/(?:time-blocks\/[^/]+|vaults\/[^/]+\/time-blocks(?:\/[^/]+\/reviewed\/confirm)?)\/?$/
const scheduleDecision = /^\/api\/v1\/vaults\/[^/]+\/synix\/connected-turns\/[^/]+\/schedule-proposals\/[12]\/decision\/?$/

export function canChangeBrowserSearch(pathname: string): boolean {
  return searchMutation.test(pathname)
}

export function canChangeTimeBlockSearch(pathname: string): boolean {
  return timeBlockMutation.test(pathname) || scheduleDecision.test(pathname)
}

const browserEntityFence = createBrowserChangeFence('synapse-browser-entity-change')
export const browserEntityVersion = browserEntityFence.version
export const beginBrowserEntityWrite = browserEntityFence.beginWrite
export const watchBrowserEntityChanges = browserEntityFence.watch

// Reviewed schedule writes invalidate Search without retiring their own Synix review.
const timeBlockFence = createBrowserChangeFence('synapse-browser-time-block-change')
export const beginTimeBlockSearchWrite = timeBlockFence.beginWrite

export function browserSearchVersion(): string | null {
  const entities = browserEntityVersion()
  const timeBlocks = timeBlockFence.version()
  return entities === null || timeBlocks === null ? null : JSON.stringify([entities, timeBlocks])
}

export function watchBrowserSearchChanges(retire: () => void): () => void {
  const stopEntities = watchBrowserEntityChanges(retire)
  const stopTimeBlocks = timeBlockFence.watch(retire)
  return () => { stopEntities(); stopTimeBlocks() }
}

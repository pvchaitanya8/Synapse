export function searchVisitKey(state: unknown): string | null {
  return state !== null && typeof state === 'object' && 'synapseSearchVisit' in state
    && typeof state.synapseSearchVisit === 'string' ? state.synapseSearchVisit : null
}

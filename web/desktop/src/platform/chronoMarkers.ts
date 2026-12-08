import { browserRequest } from './browserSession'

type MarkerSource = { source_id: string; title: string; day: string }
export type ChronoMarker = MarkerSource & (
  | { kind: 'quest'; instant: string | null; completed: boolean }
  | { kind: 'collection_date'; collection_id: string; property_id: string; property_name: string }
)

export type ChronoMarkers = { markers: ChronoMarker[]; partial: boolean }

export function markerKey(marker: ChronoMarker): string {
  return marker.kind === 'quest' ? `quest:${marker.source_id}`
    : `collection-date:${marker.source_id}:${marker.property_id}`
}

export function markerType(marker: ChronoMarker): string {
  if (marker.kind === 'collection_date') return marker.property_name
  return marker.completed ? 'Completed Quest deadline' : 'Quest deadline'
}

export function loadChronoMarkers(vaultId: string, startDay: string, endDay: string, timeZone: string, signal: AbortSignal) {
  const params = new URLSearchParams({ start_day: startDay, end_day: endDay, time_zone: timeZone })
  return browserRequest<ChronoMarkers>(`/vaults/${encodeURIComponent(vaultId)}/chrono/markers?${params}`, {
    signal, cache: 'no-store',
  })
}

export type FolderDragItemType = 'folder' | 'page' | 'canvas'

export interface FolderDragPayload {
  id: string
  type: FolderDragItemType
}

export const folderBrowserDragType = 'application/x-synapse-folder-browser-item'

let activeFolderDragPayload: FolderDragPayload | null = null

export function setFolderDragPayload(payload: FolderDragPayload) {
  activeFolderDragPayload = payload
}

export function getFolderDragPayload(): FolderDragPayload | null {
  return activeFolderDragPayload
}

export function clearFolderDragPayload() {
  activeFolderDragPayload = null
}

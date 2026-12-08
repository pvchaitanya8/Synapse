import { apiRequest } from '../api/client'
import { browserSessionGuard, currentBrowserSession } from './browserSession'
import { isDesktop } from './runtime'

export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const UPLOAD_TIMEOUT_MS = 90_000
const operations = new WeakMap<File, Map<string, string>>()

export function validateAttachmentFile(file: File): string | null {
  if (!file.size) return 'Empty files cannot be attached.'
  if (file.size > MAX_FILE_BYTES) return 'Files must be 25 MB or smaller.'
  if (!file.name.trim() || file.name.length > 255 || Array.from(file.name).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return 'Choose a file with a valid name (up to 255 characters).'
  return null
}

async function uploadFile<T>(scope: string, path: string, file: File, mime: string, signal?: AbortSignal): Promise<T> {
  const error = validateAttachmentFile(file)
  if (error) throw new Error(error)
  const checkSession = isDesktop() ? () => undefined : browserSessionGuard()
  const owner = currentBrowserSession()?.user.id ?? 'desktop'
  const key = `${owner}:${scope}`
  const fileOperations = operations.get(file) ?? new Map<string, string>()
  const id = fileOperations.get(key) ?? crypto.randomUUID()
  fileOperations.set(key, id)
  operations.set(file, fileOperations)
  const bytes = await file.arrayBuffer()
  signal?.throwIfAborted()
  checkSession()
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  signal?.throwIfAborted()
  checkSession()
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  const controller = new AbortController()
  const cancel = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = window.setTimeout(() => controller.abort(new DOMException('Upload timed out. Retry this file to check its saved state.', 'TimeoutError')), UPLOAD_TIMEOUT_MS)
  try {
    return await apiRequest<T>(`${path}/${id}/content`, {
      method: 'PUT', signal: controller.signal, body: file, skipJsonContentType: true, timeoutMs: UPLOAD_TIMEOUT_MS,
      headers: { 'Content-Type': mime, 'X-File-Name': encodeURIComponent(file.name), 'X-File-SHA256': sha256 },
    }, 'File upload')
  } finally {
    window.clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}

export function uploadQuestFile<T>(questId: string, file: File, mime: string, signal?: AbortSignal): Promise<T> {
  return uploadFile<T>(`quest:${questId}`, `/attachments/quests/${encodeURIComponent(questId)}`, file, mime, signal)
}

export type ImageTarget = { kind: 'pages' | 'canvases'; id: string; vaultId: string }
const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
}

export async function saveWorkspaceImage(target: ImageTarget, file: File, signal?: AbortSignal): Promise<string> {
  const invalid = validateAttachmentFile(file)
  if (invalid) throw new Error(invalid)
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? ''
  const mime = file.type || IMAGE_MIME_TYPES[extension]
  if (!mime || !Object.values(IMAGE_MIME_TYPES).includes(mime)) throw new Error('Use a PNG, JPG, GIF, WebP, or AVIF image.')
  if (isDesktop()) {
    const { invoke } = await import('./invoke')
    const bytes = Array.from(new Uint8Array(await file.arrayBuffer()))
    signal?.throwIfAborted()
    return invoke<string>('save_image_to_vault', { vaultId: target.vaultId, fileName: file.name, bytes })
  }
  const acknowledgment = await uploadFile<{ id: string; src: string }>(`${target.kind}:${target.id}`,
    `/media/${target.kind}/${encodeURIComponent(target.id)}`, file, mime, signal)
  if (!/^[a-f\d-]{36}$/i.test(acknowledgment.id) || acknowledgment.src !== `/api/v1/media/${acknowledgment.id}/content`) {
    throw new Error('The server returned an invalid private image reference.')
  }
  return acknowledgment.src
}

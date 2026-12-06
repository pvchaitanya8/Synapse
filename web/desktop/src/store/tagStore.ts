import { invoke } from '../platform/invoke'
import { create } from 'zustand'
import type { EntityTag, KnowledgeGraphEdge, PageVersion, Tag } from '../types/workspace'
import { useCalendarStore } from './calendarStore'
import { useCaptureStore } from './captureStore'
import { useQuestStore } from './questStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { workspaceSessionGuard } from './workspaceMutation'
import type { RecoveryDraft } from '../platform/drafts'
import type { PageVersionIdentity } from '../platform/pageVersionFormRecovery'
import { snapshotWordCount } from '../utils/pageWordCount'

type DomainEntityType = 'page' | 'canvas' | 'quest' | 'calendar_event' | 'q_card'
type KnowledgeGraphEntityType = Exclude<DomainEntityType, 'canvas'>
type EdgeType = KnowledgeGraphEdge['edge_type']

const metadataReadEpochs = new Map<string, number>()
let metadataGeneration = 0

async function readMetadata<T>(scope: string, command: string, args: Record<string, unknown>): Promise<T[] | null> {
  const guard = workspaceSessionGuard()
  const vaultId = useWorkspaceStore.getState().activeVaultId
  const generation = metadataGeneration
  const epoch = (metadataReadEpochs.get(scope) ?? 0) + 1
  metadataReadEpochs.set(scope, epoch)
  const current = () => {
    try { guard() } catch { return false }
    return generation === metadataGeneration && useWorkspaceStore.getState().activeVaultId === vaultId && metadataReadEpochs.get(scope) === epoch
  }
  try {
    const rows = await invoke<T[]>(command, args)
    return current() ? rows : null
  } catch (error) {
    if (current()) throw error
    return null
  }
}

type TagState = {
  tags: Tag[]
  entityTags: EntityTag[]
  graphEdges: KnowledgeGraphEdge[]
  pageVersions: PageVersion[]
  activeTagFilter: string | null
  activeVersionPageId: string | null

  setActiveTagFilter: (tagId: string | null) => void
  setActiveVersionPageId: (pageId: string | null) => void

  loadTags: (vaultId: string) => Promise<void>
  loadEntityTagsForEntity: (entityType: DomainEntityType, entityId: string) => Promise<void>
  loadEntityTagsByTag: (tagId: string) => Promise<void>
  loadEdgesByEntity: (entityType: DomainEntityType, entityId: string) => Promise<void>
  loadEdgesByVault: (vaultId: string) => Promise<void>
  loadPageVersions: (pageId: string) => Promise<void>

  createTag: (vaultId: string, name: string, color: string | null, iconEmoji?: string | null) => Promise<Tag>
  updateTag: (tag: Tag) => Promise<void>
  deleteTag: (tagId: string, vaultId: string) => Promise<void>

  applyTag: (tagId: string, entityType: DomainEntityType, entityId: string) => Promise<void>
  removeTag: (entityTagId: string, entityType?: DomainEntityType, entityId?: string, tagId?: string) => Promise<void>

  createEdge: (
    vaultId: string,
    sourceEntityType: KnowledgeGraphEntityType,
    sourceEntityId: string,
    targetEntityType: KnowledgeGraphEntityType,
    targetEntityId: string,
    edgeType: EdgeType,
    notes?: string | null,
  ) => Promise<void>
  updateEdge: (edge: KnowledgeGraphEdge) => Promise<void>
  deleteEdge: (edgeId: string, entityType?: DomainEntityType, entityId?: string, reviewedRevision?: string) => Promise<void>

  createPageVersion: (pageId: string, title: string, contentSnapshot: string, createdBy?: 'user' | 'auto', attempt?: object,
    form?: { identity: PageVersionIdentity; draft: RecoveryDraft | null }) => Promise<void>
  deletePageVersion: (versionId: string, pageId: string, attempt?: object) => Promise<void>
  restorePageVersion: (version: PageVersion) => Promise<void>
}

const versionReadEpochs = new Map<string, number>()
const versionDeletions = new WeakMap<object, {
  versionId: string; pageId: string; hlc: string; guard: () => void; acknowledged: boolean; running: Promise<void> | null
}>()
const versionAttempts = new WeakMap<object, {
  signature: string; version: PageVersion; formDraft: RecoveryDraft | null; guard: () => void; acknowledged: boolean; running: Promise<void> | null
}>()

function nowIso(): string {
  return new Date().toISOString()
}

function isSameEntity(edge: KnowledgeGraphEdge, entityType: DomainEntityType, entityId: string): boolean {
  return (
    (edge.source_entity_type === entityType && edge.source_entity_id === entityId) ||
    (edge.target_entity_type === entityType && edge.target_entity_id === entityId)
  )
}

function mergeGraphEdges(existingEdges: KnowledgeGraphEdge[], incomingEdges: KnowledgeGraphEdge[], shouldReplace: (edge: KnowledgeGraphEdge) => boolean): KnowledgeGraphEdge[] {
  const mergedById = new Map<string, KnowledgeGraphEdge>()

  existingEdges
    .filter((edge) => !shouldReplace(edge) && !edge.is_deleted)
    .concat(incomingEdges.filter((edge) => !edge.is_deleted))
    .forEach((edge) => {
      mergedById.set(edge.id, edge)
    })

  return Array.from(mergedById.values())
}

function resolveEntityVaultId(entityType: KnowledgeGraphEntityType, entityId: string): string | null {
  if (entityType === 'page') {
    return useWorkspaceStore.getState().pages.find((page) => page.id === entityId && !page.is_deleted)?.vault_id ?? null
  }

  if (entityType === 'quest') {
    return useQuestStore.getState().quests.find((quest) => quest.id === entityId && !quest.is_deleted)?.vault_id ?? null
  }

  if (entityType === 'calendar_event') {
    return useCalendarStore.getState().events.find((event) => event.id === entityId && !event.is_deleted)?.vault_id ?? null
  }

  return useCaptureStore.getState().captures.find((capture) => capture.id === entityId && !capture.is_deleted)?.vault_id ?? null
}

function normalizeTagName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

function normalizeTagColor(color: string | null): string | null {
  if (!color) return null
  const normalizedColor = color.trim().toLowerCase()
  return /^#[0-9a-f]{6}$/.test(normalizedColor) ? normalizedColor : null
}

function isDuplicateTagName(tags: Tag[], vaultId: string, name: string, currentTagId?: string): boolean {
  const comparableName = normalizeTagName(name).toLocaleLowerCase()
  return tags.some(
    (tag) =>
      tag.vault_id === vaultId &&
      tag.id !== currentTagId &&
      !tag.is_deleted &&
      normalizeTagName(tag.name).toLocaleLowerCase() === comparableName,
  )
}

function mergeEntityTags(existingEntityTags: EntityTag[], incomingEntityTags: EntityTag[], shouldReplace: (entityTag: EntityTag) => boolean): EntityTag[] {
  const mergedByRelationship = new Map<string, EntityTag>()

  existingEntityTags
    .filter((entityTag) => !shouldReplace(entityTag) && !entityTag.is_deleted)
    .concat(incomingEntityTags.filter((entityTag) => !entityTag.is_deleted))
    .forEach((entityTag) => {
      mergedByRelationship.set(`${entityTag.tag_id}:${entityTag.entity_type}:${entityTag.entity_id}`, entityTag)
    })

  return Array.from(mergedByRelationship.values())
}

export const useTagStore = create<TagState>((set, get) => ({
  tags: [],
  entityTags: [],
  graphEdges: [],
  pageVersions: [],
  activeTagFilter: null,
  activeVersionPageId: null,

  setActiveTagFilter: (tagId: string | null) => {
    set({ activeTagFilter: tagId })
  },

  setActiveVersionPageId: (pageId: string | null) => {
    set({ activeVersionPageId: pageId })
  },

  loadTags: async (vaultId: string) => {
    const tags = await readMetadata<Tag>(JSON.stringify(['tags', vaultId]), 'get_tags', { vaultId })
    if (!tags) return

    set((state) => {
      const tagsFromOtherVaults = state.tags.filter((tag) => tag.vault_id !== vaultId)
      const nextTags = [...tagsFromOtherVaults, ...tags.filter((tag) => !tag.is_deleted)].sort((a, b) => a.name.localeCompare(b.name))
      const hasActiveFilter = state.activeTagFilter ? nextTags.some((tag) => tag.id === state.activeTagFilter) : false
      return {
        tags: nextTags,
        activeTagFilter: hasActiveFilter ? state.activeTagFilter : null,
      }
    })
  },

  loadEntityTagsForEntity: async (entityType: DomainEntityType, entityId: string) => {
    const entityTags = await readMetadata<EntityTag>(JSON.stringify(['entity-tags', entityType, entityId]), 'get_entity_tags', {
      entityType: entityType,
      entityId: entityId,
    })
    if (!entityTags) return

    set((state) => ({
      entityTags: mergeEntityTags(
        state.entityTags,
        entityTags,
        (entityTag) => entityTag.entity_type === entityType && entityTag.entity_id === entityId,
      ),
    }))
  },

  loadEntityTagsByTag: async (tagId: string) => {
    const entityTags = await readMetadata<EntityTag>(JSON.stringify(['tag-entities', tagId]), 'get_entities_by_tag', { tagId })
    if (!entityTags) return

    set((state) => ({
      entityTags: mergeEntityTags(state.entityTags, entityTags, (entityTag) => entityTag.tag_id === tagId),
    }))
  },

  loadEdgesByEntity: async (entityType: DomainEntityType, entityId: string) => {
    const graphEdges = await readMetadata<KnowledgeGraphEdge>(JSON.stringify(['entity-edges', entityType, entityId]), 'get_edges_by_entity', {
      entityType: entityType,
      entityId: entityId,
    })
    if (!graphEdges) return

    set((state) => ({
      graphEdges: mergeGraphEdges(
        state.graphEdges,
        graphEdges,
        (edge) => isSameEntity(edge, entityType, entityId),
      ),
    }))
  },

  loadEdgesByVault: async (vaultId: string) => {
    const graphEdges = await readMetadata<KnowledgeGraphEdge>(JSON.stringify(['vault-edges', vaultId]), 'get_edges_by_vault', {
      vaultId: vaultId,
    })
    if (!graphEdges) return

    set((state) => ({
      graphEdges: mergeGraphEdges(
        state.graphEdges,
        graphEdges,
        (edge) => edge.vault_id === vaultId,
      ),
    }))
  },

  loadPageVersions: async (pageId: string) => {
    const guard = workspaceSessionGuard()
    const epoch = (versionReadEpochs.get(pageId) ?? 0) + 1
    versionReadEpochs.set(pageId, epoch)
    const pageVersions = await invoke<PageVersion[]>('get_page_versions', { pageId })
    guard()
    if (versionReadEpochs.get(pageId) !== epoch) return
    set((state) => ({
      pageVersions: state.pageVersions.filter((version) => version.page_id !== pageId).concat(pageVersions),
    }))
  },

  createTag: async (vaultId: string, name: string, color: string | null, iconEmoji?: string | null) => {
    const normalizedName = normalizeTagName(name)
    if (!normalizedName) {
      throw new Error('Tag name is required.')
    }

    if (isDuplicateTagName(get().tags, vaultId, normalizedName)) {
      throw new Error('A tag with this name already exists in this vault.')
    }

    const timestamp = nowIso()
    const tag: Tag = {
      id: crypto.randomUUID(),
      vault_id: vaultId,
      name: normalizedName,
      color: normalizeTagColor(color),
      icon_emoji: iconEmoji ?? null,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    await invoke('create_tag', { tag })
    await get().loadTags(vaultId)
    return tag
  },

  updateTag: async (tag: Tag) => {
    const normalizedName = normalizeTagName(tag.name)
    if (!normalizedName) {
      throw new Error('Tag name is required.')
    }

    if (isDuplicateTagName(get().tags, tag.vault_id, normalizedName, tag.id)) {
      throw new Error('A tag with this name already exists in this vault.')
    }

    const updatedTag: Tag = {
      ...tag,
      name: normalizedName,
      color: normalizeTagColor(tag.color),
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }
    await invoke('update_tag', { tag: updatedTag })
    await get().loadTags(updatedTag.vault_id)
  },

  deleteTag: async (tagId: string, vaultId: string) => {
    await invoke('delete_tag', { tagId: tagId, hlc: generateHlc() })
    await get().loadTags(vaultId)

    set((state) => ({
      entityTags: state.entityTags.filter((entityTag) => entityTag.tag_id !== tagId),
      activeTagFilter: state.activeTagFilter === tagId ? null : state.activeTagFilter,
    }))
  },

  applyTag: async (tagId: string, entityType: DomainEntityType, entityId: string) => {
    const knownTags = get().tags
    const tagIsKnownMissing = knownTags.length > 0 && !knownTags.some((tag) => tag.id === tagId && !tag.is_deleted)
    if (tagIsKnownMissing) {
      throw new Error('Tag is no longer available.')
    }

    const cachedEntityTag = get().entityTags.find(
      (entityTag) =>
        entityTag.tag_id === tagId &&
        entityTag.entity_type === entityType &&
        entityTag.entity_id === entityId &&
        !entityTag.is_deleted,
    )
    if (cachedEntityTag) {
      await Promise.all([get().loadEntityTagsForEntity(entityType, entityId), get().loadEntityTagsByTag(tagId)])
      return
    }

    const currentEntityTags = (await invoke('get_entity_tags', {
      entityType: entityType,
      entityId: entityId,
    })) as EntityTag[]
    if (currentEntityTags.some((entityTag) => entityTag.tag_id === tagId && !entityTag.is_deleted)) {
      set((state) => ({
        entityTags: mergeEntityTags(
          state.entityTags,
          currentEntityTags,
          (entityTag) => entityTag.entity_type === entityType && entityTag.entity_id === entityId,
        ),
      }))
      await get().loadEntityTagsByTag(tagId)
      return
    }

    const timestamp = nowIso()
    const entityTag: EntityTag = {
      id: crypto.randomUUID(),
      tag_id: tagId,
      entity_type: entityType,
      entity_id: entityId,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    await invoke('create_entity_tag', { entityTag: entityTag })
    await Promise.all([get().loadEntityTagsForEntity(entityType, entityId), get().loadEntityTagsByTag(tagId)])
  },

  removeTag: async (entityTagId: string, entityType?: DomainEntityType, entityId?: string, tagId?: string) => {
    const currentEntityTag = get().entityTags.find((item) => item.id === entityTagId)
    await invoke('delete_entity_tag', { entityTagId: entityTagId, hlc: generateHlc() })

    const nextEntityType = entityType ?? (currentEntityTag?.entity_type as DomainEntityType | undefined)
    const nextEntityId = entityId ?? currentEntityTag?.entity_id
    const nextTagId = tagId ?? currentEntityTag?.tag_id

    if (nextEntityType && nextEntityId) {
      await get().loadEntityTagsForEntity(nextEntityType, nextEntityId)
    }
    if (nextTagId) {
      await get().loadEntityTagsByTag(nextTagId)
    }
  },

  createEdge: async (
    vaultId: string,
    sourceEntityType: KnowledgeGraphEntityType,
    sourceEntityId: string,
    targetEntityType: KnowledgeGraphEntityType,
    targetEntityId: string,
    edgeType: EdgeType,
    notes?: string | null,
  ) => {
    const guard = workspaceSessionGuard()
    if (sourceEntityType === targetEntityType && sourceEntityId === targetEntityId) {
      throw new Error('A graph edge cannot reference the same source and target entity.')
    }

    const sourceVaultId = resolveEntityVaultId(sourceEntityType, sourceEntityId)
    const targetVaultId = resolveEntityVaultId(targetEntityType, targetEntityId)
    if (!sourceVaultId || !targetVaultId) {
      throw new Error('Both entities must exist before they can be connected.')
    }
    if (sourceVaultId !== vaultId || targetVaultId !== vaultId) {
      throw new Error('Manual graph edges cannot cross vaults.')
    }
    const duplicateEdge = get().graphEdges.find(
      (edge) =>
        !edge.is_deleted &&
        edge.vault_id === vaultId &&
        edge.source_entity_type === sourceEntityType &&
        edge.source_entity_id === sourceEntityId &&
        edge.target_entity_type === targetEntityType &&
        edge.target_entity_id === targetEntityId &&
        edge.edge_type === edgeType,
    )
    if (duplicateEdge) {
      throw new Error('A graph edge between these entities already exists.')
    }

    const timestamp = nowIso()
    const edge: KnowledgeGraphEdge = {
      id: crypto.randomUUID(),
      vault_id: vaultId,
      source_entity_type: sourceEntityType,
      source_entity_id: sourceEntityId,
      target_entity_type: targetEntityType,
      target_entity_id: targetEntityId,
      edge_type: edgeType,
      notes: notes ?? null,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    await invoke('create_edge', { edge })
    guard()
    await Promise.all([
      get().loadEdgesByEntity(sourceEntityType, sourceEntityId),
      get().loadEdgesByEntity(targetEntityType, targetEntityId),
    ])
    guard()
  },

  updateEdge: async (edge: KnowledgeGraphEdge) => {
    const guard = workspaceSessionGuard()
    const updatedEdge: KnowledgeGraphEdge = {
      ...edge,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    await invoke('update_edge', { edge: updatedEdge })
    guard()
    await get().loadEdgesByEntity(updatedEdge.source_entity_type as DomainEntityType, updatedEdge.source_entity_id)
    guard()
  },

  deleteEdge: async (edgeId: string, entityType?: DomainEntityType, entityId?: string, reviewedRevision?: string) => {
    const guard = workspaceSessionGuard()
    const currentEdge = get().graphEdges.find((item) => item.id === edgeId)
    await invoke('delete_edge', { edgeId, hlc: generateHlc(), ...(reviewedRevision ? { reviewedRevision } : {}) })
    guard()

    const nextEntityType = entityType ?? (currentEdge?.source_entity_type as DomainEntityType | undefined)
    const nextEntityId = entityId ?? currentEdge?.source_entity_id
    if (nextEntityType && nextEntityId) {
      await get().loadEdgesByEntity(nextEntityType, nextEntityId)
      guard()
    }
  },

  createPageVersion: async (pageId: string, title: string, contentSnapshot: string, createdBy: 'user' | 'auto' = 'user', attempt = {}, form) => {
    const signature = JSON.stringify([pageId, title, contentSnapshot, createdBy, form?.identity ?? null, form?.draft ?? null])
    const previous = versionAttempts.get(attempt)
    if (previous && previous.signature !== signature) throw new Error('Retry the original version unchanged, or review its recovery draft.')
    const timestamp = form?.identity.createdAt ?? nowIso()
    const previousVersions = get().pageVersions.filter((version) => version.page_id === pageId)
    const highestVersion = previousVersions.reduce((max, version) => Math.max(max, version.version_number), 0)
    const version: PageVersion = previous?.version ?? {
      id: form?.identity.id ?? crypto.randomUUID(),
      page_id: pageId,
      version_number: highestVersion + 1,
      title,
      content_snapshot: contentSnapshot,
      word_count: snapshotWordCount(contentSnapshot) ?? 0,
      created_by: createdBy,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    const owned = previous ?? { signature, version, formDraft: form?.draft ? structuredClone(form.draft) : null, guard: workspaceSessionGuard(), acknowledged: false, running: null }
    owned.guard()
    if (owned.acknowledged) return
    if (owned.running) return owned.running
    versionAttempts.set(attempt, owned)
    const running = (async () => {
      if (!useWorkspaceStore.getState().pages.some(page => page.id === pageId && !page.is_deleted)) {
        throw new Error('This page is unavailable. Restore it through Trash before saving a version.')
      }
      versionReadEpochs.set(pageId, (versionReadEpochs.get(pageId) ?? 0) + 1)
      await invoke('create_page_version', { version: structuredClone(owned.version),
        ...(owned.formDraft ? { versionFormDraft: structuredClone(owned.formDraft) } : {}) })
      owned.guard()
      versionReadEpochs.set(pageId, (versionReadEpochs.get(pageId) ?? 0) + 1)
      owned.acknowledged = true
      set(state => ({ pageVersions: state.pageVersions.filter(row => row.id !== owned.version.id).concat(owned.version) }))
    })()
    owned.running = running
    try { await running } finally { if (owned.running === running) owned.running = null }
  },

  deletePageVersion: async (versionId: string, pageId: string, attempt = {}) => {
    const previous = versionDeletions.get(attempt)
    if (previous && (previous.versionId !== versionId || previous.pageId !== pageId)) throw new Error('Retry the original version deletion unchanged.')
    const owned = previous ?? { versionId, pageId, hlc: generateHlc(), guard: workspaceSessionGuard(), acknowledged: false, running: null }
    owned.guard()
    if (owned.acknowledged) return
    if (owned.running) return owned.running
    const version = get().pageVersions.find(row => row.id === versionId)
    if (version && version.page_id !== pageId) throw new Error('This version belongs to another Page.')
    if (!useWorkspaceStore.getState().pages.some(page => page.id === pageId && !page.is_deleted)) throw new Error('This Page is unavailable. Review Trash before deleting a version.')
    versionDeletions.set(attempt, owned)
    const running = (async () => {
      versionReadEpochs.set(pageId, (versionReadEpochs.get(pageId) ?? 0) + 1)
      await invoke('delete_page_version', { versionId, hlc: owned.hlc })
      owned.guard()
      versionReadEpochs.set(pageId, (versionReadEpochs.get(pageId) ?? 0) + 1)
      owned.acknowledged = true
      set(state => ({ pageVersions: state.pageVersions.filter(row => row.id !== versionId) }))
    })()
    owned.running = running
    try { await running } finally { if (owned.running === running) owned.running = null }
  },

  restorePageVersion: async (version: PageVersion) => {
    const workspaceState = useWorkspaceStore.getState()
    const currentPage = workspaceState.pages.find((page) => page.id === version.page_id)
    await workspaceState.restorePageVersion(version, currentPage?.title ?? version.title)
    await get().loadPageVersions(version.page_id)
  },
}))

let previousVaultId = useWorkspaceStore.getState().activeVaultId

useWorkspaceStore.subscribe((state) => {
  const nextVaultId = state.activeVaultId
  if (nextVaultId === previousVaultId) {
    return
  }

  previousVaultId = nextVaultId
  metadataReadEpochs.clear()
  metadataGeneration++

  useTagStore.setState((currentState) => ({
    ...currentState,
    tags: [],
    entityTags: [],
    graphEdges: [],
    pageVersions: [],
    activeTagFilter: null,
    activeVersionPageId: null,
  }))

  if (!nextVaultId) {
    return
  }

  void useTagStore.getState().loadTags(nextVaultId).catch(() => undefined)
})

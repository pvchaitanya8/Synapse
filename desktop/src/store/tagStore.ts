import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import type { EntityTag, KnowledgeGraphEdge, PageVersion, Tag } from '../types/workspace'
import { useCalendarStore } from './calendarStore'
import { useCaptureStore } from './captureStore'
import { useQuestStore } from './questStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'

type DomainEntityType = 'page' | 'canvas' | 'quest' | 'calendar_event' | 'q_card'
type KnowledgeGraphEntityType = Exclude<DomainEntityType, 'canvas'>
type EdgeType = KnowledgeGraphEdge['edge_type']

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
  deleteEdge: (edgeId: string, entityType?: DomainEntityType, entityId?: string) => Promise<void>

  createPageVersion: (pageId: string, title: string, contentSnapshot: string, createdBy?: 'user' | 'auto') => Promise<void>
  deletePageVersion: (versionId: string, pageId: string) => Promise<void>
  restorePageVersion: (version: PageVersion) => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function extractText(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => extractText(item))
  }

  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap((item) => extractText(item))
  }

  return []
}

function estimateWordCount(contentSnapshot: string): number {
  let chunks: string[]
  try {
    chunks = extractText(JSON.parse(contentSnapshot) as unknown)
  } catch {
    chunks = extractText(contentSnapshot)
  }

  const words = chunks
    .join(' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  return words.length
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
    const tags = (await invoke('get_tags', { vaultId: vaultId })) as Tag[]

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
    const entityTags = (await invoke('get_entity_tags', {
      entityType: entityType,
      entityId: entityId,
    })) as EntityTag[]

    set((state) => ({
      entityTags: mergeEntityTags(
        state.entityTags,
        entityTags,
        (entityTag) => entityTag.entity_type === entityType && entityTag.entity_id === entityId,
      ),
    }))
  },

  loadEntityTagsByTag: async (tagId: string) => {
    const entityTags = (await invoke('get_entities_by_tag', { tagId: tagId })) as EntityTag[]

    set((state) => ({
      entityTags: mergeEntityTags(state.entityTags, entityTags, (entityTag) => entityTag.tag_id === tagId),
    }))
  },

  loadEdgesByEntity: async (entityType: DomainEntityType, entityId: string) => {
    const graphEdges = (await invoke('get_edges_by_entity', {
      entityType: entityType,
      entityId: entityId,
    })) as KnowledgeGraphEdge[]

    set((state) => ({
      graphEdges: mergeGraphEdges(
        state.graphEdges,
        graphEdges,
        (edge) => isSameEntity(edge, entityType, entityId),
      ),
    }))
  },

  loadEdgesByVault: async (vaultId: string) => {
    const graphEdges = (await invoke('get_edges_by_vault', {
      vaultId: vaultId,
    })) as KnowledgeGraphEdge[]

    set((state) => ({
      graphEdges: mergeGraphEdges(
        state.graphEdges,
        graphEdges,
        (edge) => edge.vault_id === vaultId,
      ),
    }))
  },

  loadPageVersions: async (pageId: string) => {
    const pageVersions = (await invoke('get_page_versions', { pageId: pageId })) as PageVersion[]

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
    await Promise.all([
      get().loadEdgesByEntity(sourceEntityType, sourceEntityId),
      get().loadEdgesByEntity(targetEntityType, targetEntityId),
    ])
  },

  updateEdge: async (edge: KnowledgeGraphEdge) => {
    const updatedEdge: KnowledgeGraphEdge = {
      ...edge,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    await invoke('update_edge', { edge: updatedEdge })
    await get().loadEdgesByEntity(updatedEdge.source_entity_type as DomainEntityType, updatedEdge.source_entity_id)
  },

  deleteEdge: async (edgeId: string, entityType?: DomainEntityType, entityId?: string) => {
    const currentEdge = get().graphEdges.find((item) => item.id === edgeId)
    await invoke('delete_edge', { edgeId: edgeId, hlc: generateHlc() })

    const nextEntityType = entityType ?? (currentEdge?.source_entity_type as DomainEntityType | undefined)
    const nextEntityId = entityId ?? currentEdge?.source_entity_id
    if (nextEntityType && nextEntityId) {
      await get().loadEdgesByEntity(nextEntityType, nextEntityId)
    }
  },

  createPageVersion: async (pageId: string, title: string, contentSnapshot: string, createdBy: 'user' | 'auto' = 'user') => {
    const timestamp = nowIso()
    const previousVersions = get().pageVersions.filter((version) => version.page_id === pageId)
    const highestVersion = previousVersions.reduce((max, version) => Math.max(max, version.version_number), 0)
    const version: PageVersion = {
      id: crypto.randomUUID(),
      page_id: pageId,
      version_number: highestVersion + 1,
      title,
      content_snapshot: contentSnapshot,
      word_count: estimateWordCount(contentSnapshot),
      created_by: createdBy,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    await invoke('create_page_version', { version })
    await get().loadPageVersions(pageId)
  },

  deletePageVersion: async (versionId: string, pageId: string) => {
    await invoke('delete_page_version', { versionId: versionId, hlc: generateHlc() })
    await get().loadPageVersions(pageId)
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

  void useTagStore.getState().loadTags(nextVaultId)
})

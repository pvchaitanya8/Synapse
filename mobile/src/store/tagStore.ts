import { create } from 'zustand'
import { tagApi } from '../api/endpoints'
import { mmkvCache } from '../cache/mmkvCache'
import type { Tag, EntityTag } from '../types/workspace'

const tagsCacheKey = (vaultId: string) => `tags:list:${vaultId}`
const pageTagsCacheKey = (pageId: string) => `tags:page:${pageId}`

function activeTags(tags: Tag[]): Tag[] {
  return tags.filter((tag) => !tag.is_deleted)
}

function activeEntityTags(entityTags: EntityTag[]): EntityTag[] {
  return entityTags.filter((entityTag) => !entityTag.is_deleted)
}

type TagState = {
  tags: Tag[]
  entityTags: EntityTag[]
  pageTags: Tag[]
  activeTagFilter: string | null

  loadTags: (vaultId: string) => Promise<void>
  setActiveTagFilter: (tagId: string | null) => void
  loadEntityTagsByTag: (tagId: string) => Promise<void>
  loadPageTags: (pageId: string) => Promise<void>
  applyTagToPage: (tagId: string, pageId: string) => Promise<void>
}

export const useTagStore = create<TagState>((set) => ({
  tags: mmkvCache.get<Tag[]>('tags:list') ?? [],
  entityTags: [],
  pageTags: [],
  activeTagFilter: null,

  loadTags: async (vaultId) => {
    const cached = mmkvCache.get<Tag[]>(tagsCacheKey(vaultId))
    if (cached) {
      set({ tags: activeTags(cached) })
    }

    const tags = activeTags(await tagApi.list(vaultId))
    set({ tags })
    mmkvCache.set('tags:list', tags)
    mmkvCache.set(tagsCacheKey(vaultId), tags)
  },

  setActiveTagFilter: (tagId) => set({ activeTagFilter: tagId }),

  loadEntityTagsByTag: async (tagId) => {
    const entityTags = activeEntityTags(await tagApi.getEntities(tagId))
    set({ entityTags })
  },

  loadPageTags: async (pageId) => {
    const cached = mmkvCache.get<Tag[]>(pageTagsCacheKey(pageId))
    if (cached) {
      set({ pageTags: activeTags(cached) })
    } else {
      set({ pageTags: [] })
    }

    const pageTags = activeTags(await tagApi.getEntityTags('page', pageId))
    set({ pageTags })
    mmkvCache.set(pageTagsCacheKey(pageId), pageTags)
  },

  applyTagToPage: async (tagId, pageId) => {
    await tagApi.addEntityTag({
      tag_id: tagId,
      entity_type: 'page',
      entity_id: pageId,
    })
    const pageTags = activeTags(await tagApi.getEntityTags('page', pageId))
    set({ pageTags })
    mmkvCache.set(pageTagsCacheKey(pageId), pageTags)
  },
}))

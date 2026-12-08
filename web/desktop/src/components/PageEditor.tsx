import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { Extension, type Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useNavigate } from 'react-router-dom'
import CanvasBacklinksPanel from './CanvasBacklinksPanel'
import { CollectionPageContext, DirectFilingSource } from './DatabankProvenance'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { Image } from '@tiptap/extension-image'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import KnowledgeGraphPanel from './KnowledgeGraphPanel'
import TagManager from './TagManager'
import TagSuggestionBar from './TagSuggestionBar'
import RelatedNotesPanel from './RelatedNotesPanel'
import VersionHistoryPanel from './VersionHistoryPanel'
import ActionItemDetector from './ActionItemDetector'
import FreezeDialog from './FreezeDialog'
import type { RecoveryDraft } from '../platform/drafts'
import { readPageVersionForm } from '../platform/pageVersionFormRecovery'
import ConfirmDialog from './ConfirmDialog'
import PageQuestLauncher, { type PageQuestLauncherHandle } from './PageQuestLauncher'
import InsertPageTemplateDialog from './InsertPageTemplateDialog'
import { useAuthStore } from '../store/authStore'
import SlashCommandPalette, { type SlashCommand } from './SlashCommandPalette'
import { useSynixStore } from '../store/synixStore'
import type { Block } from '../types/workspace'
import { derivePageBacklinks, useWorkspaceStore, type PageBacklink } from '../store/workspaceStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { generateRankBetween } from '../utils/lexorank'
import { generatePageBlockRank } from '../utils/pageBlockRank'
import { CloseIcon, GraphIcon, ImageIcon, InboxIcon, PageIcon, PlusIcon, QuestsIcon, TableIcon, VaultIcon } from './icons'
import { useToast } from './ui/toastContext'
import { reportError } from '../utils/telemetry'
import { ArrowDown, ArrowUp, Check, FileText, GripVertical, Heading1, Heading2, Heading3, History, Image as ImageLucide, List, ListOrdered, MoreHorizontal, Plus, Quote, Settings, Snowflake, Table2, TextIcon, Trash2 } from './ui/icons'
import { isDesktop } from '../platform/runtime'
import { saveWorkspaceImage } from '../platform/fileUploads'
import { useNavigationWork } from '../platform/navigationContext'
import { keepPageEdits, type PendingPageEdit } from '../platform/pageEditRecovery'
import { browserDraftLease } from '../platform/browserSession'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { PageEditCheckpoints } from '../platform/pageEditCheckpoints'
import type { CheckpointState } from '../platform/draftCheckpoint'
import { Button } from './ui/Button'
import Select from './ui/Select'
import { createParagraphDoc, hasBlockContentChange, parseBlockContent } from '../utils/editorDocument'

// Module-level stable reference — avoids creating a new array on every BlockItem render
const BLOCK_EXTENSIONS = [
  StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
  Placeholder.configure({ placeholder: 'Type something...' }),
  Image.configure({ inline: false, allowBase64: true }),
  Table.configure({ resizable: true }),
  TableRow,
  TableCell,
  TableHeader,
]

const WIKILINK_PATTERN = /\[\[([^\]\n]{1,120})\]\]/g
const WIKILINK_PLUGIN_KEY = new PluginKey<DecorationSet>('synapseWikilink')
const WIKILINK_BASE_CLASS = 'cursor-pointer rounded-[var(--radius-sm)] px-1 font-medium transition-colors'
const WIKILINK_RESOLVED_CLASS = 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)] hover:bg-[var(--surface-2)]'
const WIKILINK_MISSING_CLASS = 'border border-[var(--color-warning)] bg-[color-mix(in_oklab,var(--color-warning)_12%,var(--surface-1))] text-[var(--color-warning)] hover:bg-[var(--surface-2)]'
const BLOCK_DRAG_MIME = 'application/x-synapse-block-id'
const BLOCK_CONTAINMENT_STYLE: CSSProperties = {
  contain: 'layout style',
}
const MAX_IMAGE_UPLOAD_BYTES = 25 * 1024 * 1024
const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
])
const SUPPORTED_IMAGE_ACCEPT = 'image/avif,image/gif,image/jpeg,image/png,image/webp'
const SUPPORTED_IMAGE_EXTENSIONS = new Set(['avif', 'gif', 'jpeg', 'jpg', 'png', 'webp'])

function nowIso(): string {
  return new Date().toISOString()
}

function normalizeWikilinkTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ')
}

function errorFromUnknown(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error
  if (typeof error === 'string' && error.trim()) return new Error(error)
  return new Error(fallback)
}

function findWikilinkTargetPage(title: string) {
  const normalizedTitle = normalizeWikilinkTitle(title).toLocaleLowerCase()
  const workspace = useWorkspaceStore.getState()
  if (!workspace.activeVaultId || !normalizedTitle) return null

  return workspace.pages.find(
    (page) =>
      page.vault_id === workspace.activeVaultId &&
      !page.is_deleted &&
      normalizeWikilinkTitle(page.title).toLocaleLowerCase() === normalizedTitle,
  ) ?? null
}

function buildWikilinkDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []

  doc.descendants((node, position) => {
    if (!node.isText || !node.text) return

    WIKILINK_PATTERN.lastIndex = 0
    let match = WIKILINK_PATTERN.exec(node.text)
    while (match) {
      const title = normalizeWikilinkTitle(match[1])
      if (title) {
        const targetPage = findWikilinkTargetPage(title)
        const start = position + match.index
        const end = start + match[0].length
        decorations.push(
          Decoration.inline(start, end, {
            class: `${WIKILINK_BASE_CLASS} ${targetPage ? WIKILINK_RESOLVED_CLASS : WIKILINK_MISSING_CLASS}`,
            'data-synapse-wikilink-title': title,
            'data-synapse-wikilink-page-id': targetPage?.id ?? '',
            title: targetPage ? `Open ${targetPage.title}` : `Create ${title}`,
          }),
        )
      }
      match = WIKILINK_PATTERN.exec(node.text)
    }
  })

  return DecorationSet.create(doc, decorations)
}

const WikilinkExtension = Extension.create({
  name: 'synapseWikilink',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: WIKILINK_PLUGIN_KEY,
        state: {
          init: (_config, state) => buildWikilinkDecorations(state.doc),
          apply: (transaction) => buildWikilinkDecorations(transaction.doc),
        },
        props: {
          decorations(state) {
            return WIKILINK_PLUGIN_KEY.getState(state) ?? DecorationSet.empty
          },
          handleClick(_view, _position, event) {
            const target = event.target
            if (!(target instanceof HTMLElement)) return false

            const linkElement = target.closest('[data-synapse-wikilink-title]')
            if (!(linkElement instanceof HTMLElement)) return false

            const title = normalizeWikilinkTitle(linkElement.dataset.synapseWikilinkTitle ?? '')
            const workspace = useWorkspaceStore.getState()
            const vaultId = workspace.activeVaultId
            const sourcePage = workspace.pages.find((page) => page.id === workspace.activePageId)
            const folderId = sourcePage?.folder_id ?? workspace.activeFolderId
            if (!title || !vaultId) return false

            event.preventDefault()
            void workspace.openOrCreateWikilinkPage(vaultId, folderId, title)
              .then((page) => window.dispatchEvent(new CustomEvent('synapse-open-page', { detail: { pageId: page.id, vaultId: page.vault_id } })))
              .catch((error) => {
                void reportError(errorFromUnknown(error, `Failed to open wikilink ${title}`), undefined, crypto.randomUUID())
              })
            return true
          },
        },
      }),
    ]
  },
})

const BLOCK_EXTENSIONS_WITH_WIKILINK = [...BLOCK_EXTENSIONS, WikilinkExtension]

function createEmptyDocJson(): string {
  return JSON.stringify(createParagraphDoc(''))
}

function getFileExtension(fileName: string): string {
  const extension = fileName.split('.').pop()
  return extension ? extension.toLowerCase() : ''
}

function getOrderedPageBlocks(blocks: Block[], pageId: string | null): Block[] {
  if (!pageId) return []

  const pageBlocks: Block[] = []
  let previousRank: string | null = null
  let isAlreadyOrdered = true
  for (const block of blocks) {
    if (block.page_id !== pageId || block.is_deleted) continue
    if (previousRank !== null && previousRank.localeCompare(block.ordering_index) > 0) {
      isAlreadyOrdered = false
    }
    pageBlocks.push(block)
    previousRank = block.ordering_index
  }

  return isAlreadyOrdered
    ? pageBlocks
    : pageBlocks.sort((a, b) => a.ordering_index.localeCompare(b.ordering_index))
}

function validateImageFile(file: File): string | null {
  const extension = getFileExtension(file.name)
  if (!SUPPORTED_IMAGE_EXTENSIONS.has(extension)) {
    return 'Use a PNG, JPG, GIF, WebP, or AVIF image.'
  }
  if (file.type && !SUPPORTED_IMAGE_MIME_TYPES.has(file.type)) {
    return 'Use a PNG, JPG, GIF, WebP, or AVIF image.'
  }
  if (file.size === 0) {
    return 'The selected image is empty.'
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    return 'Images must be 25 MB or smaller.'
  }
  return null
}

function firstFile(files: FileList): File | null {
  return files.item(0)
}

function formatUploadError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

type DragPosition = 'above' | 'below'

function getBlockDropPosition(event: DragEvent<HTMLDivElement>): DragPosition {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientY < rect.top + rect.height / 2 ? 'above' : 'below'
}

type BlockItemProps = {
  block: Block
  onUpdate: (block: Block, mode?: BlockPersistMode) => void
  onComposition: (blockId: string, composing: boolean) => void
  onDelete: (blockId: string) => void
  onAddBefore: (blockId: string) => void
  onAddAfter: (blockId: string) => void
  onMoveUp: (blockId: string) => void
  onMoveDown: (blockId: string) => void
  onSlashStateChange: (state: SlashState | null) => void
  onEditorReady: (blockId: string, editor: Editor | null) => void
  onImageFile: (blockId: string, file: File) => void
  onBlockDragStart: (blockId: string, event: DragEvent<HTMLButtonElement>) => void
  onBlockDragOver: (blockId: string, event: DragEvent<HTMLDivElement>) => void
  onBlockDrop: (blockId: string, event: DragEvent<HTMLDivElement>) => void
  onBlockDragLeave: (blockId: string, event: DragEvent<HTMLDivElement>) => void
  onBlockDragEnd: () => void
  isHighlighted: boolean
  isDragging: boolean
  dragOverPosition: DragPosition | null
  canMoveUp: boolean
  canMoveDown: boolean
  isImageUploading: boolean
  imageError: string | null
}

type SlashState = {
  blockId: string
  query: string
  position: { top: number; left: number }
}

type BlockPersistMode = 'debounced' | 'immediate'
type PageSaveState = 'saved' | 'saving' | 'unsaved' | 'error'

const BLOCK_TYPE_OPTIONS = [
  { value: 'text', label: 'Text', icon: TextIcon },
  { value: 'heading_1', label: 'Heading 1', icon: Heading1 },
  { value: 'heading_2', label: 'Heading 2', icon: Heading2 },
  { value: 'heading_3', label: 'Heading 3', icon: Heading3 },
  { value: 'bulleted_list', label: 'Bulleted list', icon: List },
  { value: 'numbered_list', label: 'Numbered list', icon: ListOrdered },
  { value: 'quote', label: 'Quote', icon: Quote },
  { value: 'code', label: 'Code', icon: FileText },
  { value: 'divider', label: 'Divider', icon: MoreHorizontal },
  { value: 'table', label: 'Table', icon: Table2 },
  { value: 'image', label: 'Image', icon: ImageLucide },
] as const

function blockTypeLabel(value: string): string {
  return BLOCK_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? 'Text'
}

function getSlashPosition(editor: Editor): { top: number; left: number } | null {
  try {
    const coords = editor.view.coordsAtPos(editor.state.selection.from)
    return { top: coords.bottom + 8, left: coords.left }
  } catch {
    const rect = editor.view.dom.getBoundingClientRect()
    return { top: rect.bottom + 8, left: rect.left }
  }
}

function getSlashQuery(editor: Editor): string | null {
  const text = editor.getText()
  if (!text.startsWith('/') || text.includes('\n')) return null
  const query = text.slice(1)
  return /\s/.test(query) ? null : query
}

function blockTypeForSlashCommand(commandId: string): string {
  const types: Record<string, string> = {
    text: 'text',
    heading1: 'heading_1',
    heading2: 'heading_2',
    heading3: 'heading_3',
    bullet: 'bulleted_list',
    numbered: 'numbered_list',
    todo: 'todo',
    quote: 'quote',
    code: 'code',
    divider: 'divider',
    table: 'table',
    image: 'image',
  }
  return types[commandId] ?? 'text'
}

function applySlashCommandToEditor(editor: Editor, commandId: string) {
  if (commandId === 'text') {
    editor.chain().focus().clearContent().setParagraph().run()
  } else if (commandId === 'heading1') {
    editor.chain().focus().clearContent().setHeading({ level: 1 }).run()
  } else if (commandId === 'heading2') {
    editor.chain().focus().clearContent().setHeading({ level: 2 }).run()
  } else if (commandId === 'heading3') {
    editor.chain().focus().clearContent().setHeading({ level: 3 }).run()
  } else if (commandId === 'bullet') {
    editor.chain().focus().clearContent().toggleBulletList().run()
  } else if (commandId === 'numbered') {
    editor.chain().focus().clearContent().toggleOrderedList().run()
  } else if (commandId === 'todo') {
    editor.chain().focus().clearContent().setParagraph().insertContent('[ ] ').run()
  } else if (commandId === 'quote') {
    editor.chain().focus().clearContent().setBlockquote().run()
  } else if (commandId === 'code') {
    editor.chain().focus().clearContent().setCodeBlock().run()
  } else if (commandId === 'divider') {
    editor.chain().focus().clearContent().setHorizontalRule().run()
  } else if (commandId === 'table') {
    editor.chain().focus().clearContent().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
  } else if (commandId === 'image') {
    editor.chain().focus().clearContent().setParagraph().run()
  }
}

function applyBlockTypeToEditor(editor: Editor, blockType: string) {
  if (blockType === 'text') {
    editor.chain().focus().setParagraph().run()
  } else if (blockType === 'heading_1') {
    editor.chain().focus().setHeading({ level: 1 }).run()
  } else if (blockType === 'heading_2') {
    editor.chain().focus().setHeading({ level: 2 }).run()
  } else if (blockType === 'heading_3') {
    editor.chain().focus().setHeading({ level: 3 }).run()
  } else if (blockType === 'bulleted_list') {
    if (!editor.isActive('bulletList')) editor.chain().focus().toggleBulletList().run()
  } else if (blockType === 'numbered_list') {
    if (!editor.isActive('orderedList')) editor.chain().focus().toggleOrderedList().run()
  } else if (blockType === 'quote') {
    editor.chain().focus().setBlockquote().run()
  } else if (blockType === 'code') {
    editor.chain().focus().setCodeBlock().run()
  } else if (blockType === 'divider') {
    editor.chain().focus().setHorizontalRule().run()
  } else if (blockType === 'table') {
    if (!editor.isActive('table')) {
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    }
  } else if (blockType === 'image') {
    editor.chain().focus().setParagraph().run()
  }
}

function pageBlockRank(before: string | null, after: string | null): string {
  return isDesktop() ? generateRankBetween(before, after) : generatePageBlockRank(before, after)
}

function generateRankForInsertion(orderedBlocks: Block[], movingBlockId: string, insertIndex: number): string | null {
  const movingBlock = orderedBlocks.find((block) => block.id === movingBlockId)
  if (!movingBlock) return null

  const remainingBlocks = orderedBlocks.filter((block) => block.id !== movingBlockId)
  const boundedInsertIndex = Math.max(0, Math.min(insertIndex, remainingBlocks.length))
  const beforeRank = remainingBlocks[boundedInsertIndex - 1]?.ordering_index ?? null
  const afterRank = remainingBlocks[boundedInsertIndex]?.ordering_index ?? null

  if (beforeRank === null && afterRank === null) return pageBlockRank(null, null)
  return pageBlockRank(beforeRank, afterRank)
}

const BlockItem = memo(function BlockItem({
  block,
  onUpdate,
  onComposition,
  onDelete,
  onAddBefore,
  onAddAfter,
  onMoveUp,
  onMoveDown,
  onSlashStateChange,
  onEditorReady,
  onImageFile,
  onBlockDragStart,
  onBlockDragOver,
  onBlockDrop,
  onBlockDragLeave,
  onBlockDragEnd,
  isHighlighted,
  isDragging,
  dragOverPosition,
  canMoveUp,
  canMoveDown,
  isImageUploading,
  imageError,
}: BlockItemProps) {
  const domRef = useRef<HTMLDivElement>(null)
  const [isTableActive, setIsTableActive] = useState(false)
  const [isTableDeletePending, setIsTableDeletePending] = useState(false)

  // Refs so the TipTap onBlur closure always reads the latest values
  // without recreating the editor on every prop change
  const onUpdateRef = useRef(onUpdate)
  const latestBlock = useRef(block)
  const composing = useRef(false)
  const onCompositionRef = useRef(onComposition)
  onCompositionRef.current = onComposition
  onUpdateRef.current = onUpdate
  latestBlock.current = block
  const initialContent = useRef(block.content)
  const initialDocument = useRef<string | null>(null)
  const contentChanged = (serialized: string) => hasBlockContentChange(serialized,
    latestBlock.current.content, initialContent.current, initialDocument.current)

  const emitBlockUpdate = (nextBlock: Block, mode: BlockPersistMode = 'debounced') => {
    latestBlock.current = nextBlock
    onUpdateRef.current(nextBlock, mode)
  }

  useEffect(() => {
    if (isHighlighted && domRef.current) {
      domRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [isHighlighted])

  const editor = useEditor({
    extensions: BLOCK_EXTENSIONS_WITH_WIKILINK,
    content: parseBlockContent(block.content),
    onCreate: ({ editor: currentEditor }) => { initialDocument.current = JSON.stringify(currentEditor.getJSON()) },
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': `Page block: ${blockTypeLabel(block.block_type)}`,
      },
      handleDOMEvents: {
        compositionstart: () => {
          composing.current = true
          onCompositionRef.current(latestBlock.current.id, true)
          return false
        },
        compositionend: view => {
          queueMicrotask(() => {
            if (view.isDestroyed) return
            composing.current = false
            onCompositionRef.current(latestBlock.current.id, false)
            const serialized = JSON.stringify(view.state.doc.toJSON())
            if (contentChanged(serialized)) emitBlockUpdate({ ...latestBlock.current, content: serialized })
          })
          return false
        },
      },
    },
    onBlur: ({ editor: currentEditor }) => {
      if (composing.current || currentEditor.view.composing) return
      const serialized = JSON.stringify(currentEditor.getJSON())
      if (contentChanged(serialized)) {
        emitBlockUpdate({ ...latestBlock.current, content: serialized }, 'immediate')
      }
    },
    onSelectionUpdate: ({ editor: currentEditor }) => {
      setIsTableActive(currentEditor.isActive('table'))
    },
    onUpdate: ({ editor: currentEditor }) => {
      if (composing.current || currentEditor.view.composing) return
      setIsTableActive(currentEditor.isActive('table'))
      const serialized = JSON.stringify(currentEditor.getJSON())
      if (contentChanged(serialized)) {
        emitBlockUpdate({ ...latestBlock.current, content: serialized }, 'debounced')
      }
      const slashQuery = getSlashQuery(currentEditor)
      if (slashQuery !== null) {
        const position = getSlashPosition(currentEditor)
        if (!position) return
        onSlashStateChange({
          blockId: latestBlock.current.id,
          query: slashQuery,
          position,
        })
      } else {
        onSlashStateChange(null)
      }
    },
  })

  useEffect(() => {
    onEditorReady(block.id, editor)
    return () => onEditorReady(block.id, null)
  }, [block.id, editor, onEditorReady])

  const persistCurrentEditor = (blockType = latestBlock.current.block_type) => {
    if (!editor || composing.current || editor.view.composing) return
    emitBlockUpdate({
      ...latestBlock.current,
      block_type: blockType,
      content: JSON.stringify(editor.getJSON()),
    }, 'immediate')
  }

  const deleteActiveTable = () => {
    if (!editor) return
    editor.chain().focus().deleteTable().run()
    persistCurrentEditor('text')
    setIsTableDeletePending(false)
  }

  return (
    <div
      ref={domRef}
      className={`page-block group relative flex flex-col ${isDragging ? 'opacity-60' : ''}`}
      onDragOver={(event) => onBlockDragOver(block.id, event)}
      onDrop={(event) => onBlockDrop(block.id, event)}
      onDragLeave={(event) => onBlockDragLeave(block.id, event)}
      style={{
        ...BLOCK_CONTAINMENT_STYLE,
        outline: isHighlighted ? '2px solid var(--accent-blue-mid)' : undefined,
        outlineOffset: isHighlighted ? '4px' : undefined,
      }}
    >
      {dragOverPosition === 'above' && (
        <div className="pointer-events-none absolute -top-1 left-2 right-2 z-20 h-0.5 rounded-full bg-[var(--accent-blue-bright)] shadow-[0_0_12px_var(--accent-blue-mid)]" />
      )}
      {dragOverPosition === 'below' && (
        <div className="pointer-events-none absolute -bottom-1 left-2 right-2 z-20 h-0.5 rounded-full bg-[var(--accent-blue-bright)] shadow-[0_0_12px_var(--accent-blue-mid)]" />
      )}
      <button
        type="button"
        draggable
        aria-label="Drag block"
        title="Drag block"
        onPointerDown={(event) => event.stopPropagation()}
        onDragStart={(event) => onBlockDragStart(block.id, event)}
        onDragEnd={onBlockDragEnd}
        className={`page-block-drag absolute -left-8 top-1 z-10 flex h-7 w-7 cursor-grab items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)] active:cursor-grabbing group-hover:opacity-100 group-focus-within:opacity-100 ${isDragging ? 'opacity-100' : ''}`}
      >
        <GripVertical size={16} aria-hidden="true" />
      </button>
      <div className="page-block-toolbar flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className="page-block-type" aria-label={`Change block type. Current type: ${blockTypeLabel(block.block_type)}`}>
              {blockTypeLabel(block.block_type)}
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="page-menu-content" sideOffset={5} align="start">
              {BLOCK_TYPE_OPTIONS.map((option) => {
                const Icon = option.icon
                return <DropdownMenu.Item
                  key={option.value}
                  className="page-menu-item"
                  onSelect={() => {
                    if (editor) {
                      applyBlockTypeToEditor(editor, option.value)
                      persistCurrentEditor(option.value)
                    } else {
                      emitBlockUpdate({ ...latestBlock.current, block_type: option.value }, 'immediate')
                    }
                  }}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span>{option.label}</span>
                  {block.block_type === option.value && <Check size={14} className="page-menu-check" aria-hidden="true" />}
                </DropdownMenu.Item>
              })}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <button
          className="page-icon-button"
          type="button"
          aria-label="Move block up"
          title="Move block up"
          disabled={!canMoveUp}
          onClick={() => onMoveUp(block.id)}
        >
          <ArrowUp size={15} aria-hidden="true" />
        </button>
        <button
          className="page-icon-button"
          type="button"
          aria-label="Move block down"
          title="Move block down"
          disabled={!canMoveDown}
          onClick={() => onMoveDown(block.id)}
        >
          <ArrowDown size={15} aria-hidden="true" />
        </button>
        <button
          className="page-icon-button"
          type="button"
          aria-label="Add block before"
          title="Add block before"
          onClick={() => onAddBefore(block.id)}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        <button
          className="page-icon-button"
          type="button"
          aria-label="Add block after"
          title="Add block after"
          onClick={() => onAddAfter(block.id)}
        >
          <Plus size={15} aria-hidden="true" className="rotate-180" />
        </button>
        <button
          className="page-icon-button page-icon-button-danger"
          type="button"
          aria-label="Delete block"
          onClick={() => onDelete(block.id)}
        >
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </div>
      <div
        className="page-block-content"
        aria-busy={isImageUploading}
        onDragOver={(event) => {
          if (event.dataTransfer.files.length > 0) {
            event.preventDefault()
          }
        }}
        onDrop={(event) => {
          const file = firstFile(event.dataTransfer.files)
          if (!file) return
          event.preventDefault()
          void onImageFile(block.id, file)
        }}
        onPaste={(event) => {
          const file = firstFile(event.clipboardData.files)
          if (!file) return
          event.preventDefault()
          void onImageFile(block.id, file)
        }}
      >
        <EditorContent editor={editor} />
      </div>
      {editor && isTableActive && (
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2">
          <button
            type="button"
            onClick={() => {
              editor.chain().focus().addColumnAfter().run()
              persistCurrentEditor('table')
            }}
            className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
          >
            Add column
          </button>
          <button
            type="button"
            onClick={() => {
              editor.chain().focus().addRowAfter().run()
              persistCurrentEditor('table')
            }}
            className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
          >
            Add row
          </button>
          <button
            type="button"
            onClick={() => setIsTableDeletePending(true)}
            className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--color-danger)] transition-colors hover:bg-[var(--bg-surface-3)]"
          >
            Delete table
          </button>
        </div>
      )}
      {(isImageUploading || imageError) && (
        <div
          role={imageError ? 'alert' : 'status'}
          className={`rounded-[var(--radius-sm)] border px-3 py-2 text-xs ${
            imageError
              ? 'border-[var(--color-danger)] bg-[var(--bg-surface-2)] text-[var(--color-danger)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]'
          }`}
        >
          {imageError ?? 'Uploading image...'}
        </div>
      )}
      {isTableDeletePending && (
        <ConfirmDialog
          title="Delete this table?"
          body="This table will be removed from the current block."
          confirmLabel="Delete table"
          isDanger
          onCancel={() => setIsTableDeletePending(false)}
          onConfirm={deleteActiveTable}
        />
      )}
    </div>
  )
}, (prev, next) =>
  prev.block.id === next.block.id &&
  prev.block.content === next.block.content &&
  prev.block.block_type === next.block.block_type &&
  prev.block.ordering_index === next.block.ordering_index &&
  prev.isHighlighted === next.isHighlighted &&
  prev.isDragging === next.isDragging &&
  prev.dragOverPosition === next.dragOverPosition &&
  prev.onUpdate === next.onUpdate &&
  prev.onComposition === next.onComposition &&
  prev.onDelete === next.onDelete &&
  prev.onAddBefore === next.onAddBefore &&
  prev.onAddAfter === next.onAddAfter &&
  prev.onMoveUp === next.onMoveUp &&
  prev.onMoveDown === next.onMoveDown &&
  prev.onSlashStateChange === next.onSlashStateChange &&
  prev.onEditorReady === next.onEditorReady &&
  prev.onImageFile === next.onImageFile &&
  prev.onBlockDragStart === next.onBlockDragStart &&
  prev.onBlockDragOver === next.onBlockDragOver &&
  prev.onBlockDrop === next.onBlockDrop &&
  prev.onBlockDragLeave === next.onBlockDragLeave &&
  prev.onBlockDragEnd === next.onBlockDragEnd &&
  prev.canMoveUp === next.canMoveUp &&
  prev.canMoveDown === next.canMoveDown &&
  prev.isImageUploading === next.isImageUploading &&
  prev.imageError === next.imageError
)

const DEFAULT_PAGE_EMOJI = '📄'
const COMMON_EMOJIS = [
  '📄','📝','💡','🗒️','🔖','📌',
  '🗓️','⚡','🎯','🔮','💎','🚀',
  '🌟','📊','🗂️','🔑','💻','🧠',
  '📚','🎨','🔬','🌐','📈','✅',
  '🎵','🏆','🔐','💬','🌿','🔧',
  '📧','🎭','🔥','⭐','🗺️','📋',
]

function BacklinksPanel({ backlinks, onOpenPage }: { backlinks: PageBacklink[]; onOpenPage: (pageId: string) => void }) {
  const [isOpen, setIsOpen] = useState(false)

  return (
    <section className="mt-6 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)]">
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-surface-2)]"
        aria-expanded={isOpen}
      >
        <span className="flex min-w-0 items-center gap-2">
          <PageIcon size={16} className="shrink-0 text-[var(--accent-blue-bright)]" />
          <span className="font-ui text-sm font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">Backlinks</span>
          <span className="rounded-full bg-[var(--accent-surface)] px-2 py-0.5 text-xs text-[var(--accent-blue-bright)]">
            {backlinks.length}
          </span>
        </span>
        <span className={`text-xs text-[var(--text-muted)] transition-transform ${isOpen ? 'rotate-90' : ''}`} aria-hidden="true">
          &gt;
        </span>
      </button>

      {isOpen && (
        <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] p-3">
          {backlinks.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">No pages link here yet.</p>
          ) : (
            backlinks.map((backlink) => (
              <article
                key={backlink.blockId}
                className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3"
              >
                <button
                  type="button"
                  onClick={() => onOpenPage(backlink.sourcePageId)}
                  className="mb-1 flex w-full min-w-0 items-center gap-2 text-left text-sm font-medium text-[var(--text-primary)] transition-colors hover:text-[var(--accent-blue-bright)]"
                >
                  <PageIcon size={14} className="shrink-0" />
                  <span className="truncate">{backlink.sourcePageTitle}</span>
                  {backlink.occurrenceCount > 1 && (
                    <span className="shrink-0 rounded-full bg-[var(--accent-surface)] px-1.5 py-0.5 text-[10px] text-[var(--accent-blue-bright)]">
                      {backlink.occurrenceCount}
                    </span>
                  )}
                </button>
                <p className="line-clamp-2 text-xs leading-5 text-[var(--text-muted)]">{backlink.snippet}</p>
                <div className="mt-2 text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  {backlink.blockType.replaceAll('_', ' ')}
                </div>
              </article>
            ))
          )}
        </div>
      )}
    </section>
  )
}

export default function PageEditor({ recoveredVersionForm = null, onVersionFormClosed }: {
  recoveredVersionForm?: RecoveryDraft | null; onVersionFormClosed?: (draft: RecoveryDraft) => void
} = {}) {
  const { toast } = useToast()
  const navigationWork = useNavigationWork()
  const navigate = useNavigate()
  const pages = useWorkspaceStore((state) => state.pages)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const blocks = useWorkspaceStore((state) => state.blocks)
  const activePageId = useWorkspaceStore((state) => state.activePageId)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeVault = useMemo(() => vaults.find((v) => v.id === activeVaultId), [vaults, activeVaultId])
  const isLocalVaultActive = activeVault?.vault_type === 'local'
  const userId = useAuthStore(state => state.user?.id)
  const pageQuestLauncher = useRef<PageQuestLauncherHandle>(null)
  const ownsBrowserVault = !isDesktop() && activeVault?.vault_type === 'cloud' && activeVault.user_id === userId
  const renamePage = useWorkspaceStore((state) => state.renamePage)
  const movePage = useWorkspaceStore((state) => state.movePage)
  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const setPagePinned = useWorkspaceStore((state) => state.setPagePinned)
  const updatePageMeta = useWorkspaceStore((state) => state.updatePageMeta)
  const folders = useWorkspaceStore((state) => state.folders)
  const upsertBlock = useWorkspaceStore((state) => state.upsertBlock)
  const reorderBlock = useWorkspaceStore((state) => state.reorderBlock)
  const deleteBlock = useWorkspaceStore((state) => state.deleteBlock)

  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const [restoredDocumentGeneration, setRestoredDocumentGeneration] = useState(0)
  const historyOpenRef = useRef(false)
  const historyButtonRef = useRef<HTMLButtonElement>(null)
  const historyReturnFocusRef = useRef<HTMLElement | null>(null)
  const shouldRestoreHistoryFocusRef = useRef(false)
  const [isFreezeOpen, setIsFreezeOpen] = useState(false)
  const [templateInsert, setTemplateInsert] = useState<{ page: string; trigger: HTMLElement } | null>(null)
  const versionReturnFocusRef = useRef<HTMLElement | null>(null)
  const resumedVersion = recoveredVersionForm?.vaultId === activeVaultId && readPageVersionForm(recoveredVersionForm).pageId === activePageId
    ? recoveredVersionForm : null

  const [isEmojiPickerOpen, setIsEmojiPickerOpen] = useState(false)
  const [isMetadataPanelOpen, setIsMetadataPanelOpen] = useState(false)
  const [isMovingFolder, setIsMovingFolder] = useState(false)
  const [folderMoveError, setFolderMoveError] = useState<string | null>(null)
  const folderMoveRequest = useRef<{ pending: boolean } | null>(null)
  useLayoutEffect(() => {
    folderMoveRequest.current = null
    setIsMovingFolder(false)
    setFolderMoveError(null)
    return () => { folderMoveRequest.current = null }
  }, [activePageId, activeVaultId])
  const [isContextOpen, setIsContextOpen] = useState(false)
  const [slashState, setSlashState] = useState<SlashState | null>(null)
  const [pendingImageBlockId, setPendingImageBlockId] = useState<string | null>(null)
  const [draggedBlockId, setDraggedBlockId] = useState<string | null>(null)
  const [dragOverBlockId, setDragOverBlockId] = useState<string | null>(null)
  const [dragOverPosition, setDragOverPosition] = useState<DragPosition>('below')
  const [uploadingImageBlockIds, setUploadingImageBlockIds] = useState<Set<string>>(() => new Set())
  const [blockImageErrors, setBlockImageErrors] = useState<Map<string, string>>(() => new Map())
  const [isBannerUploading, setIsBannerUploading] = useState(false)
  const [bannerUploadError, setBannerUploadError] = useState<string | null>(null)
  const [pendingDeleteBlockId, setPendingDeleteBlockId] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<PageSaveState>('saved')
  const [saveError, setSaveError] = useState<string | null>(null)
  const blockEditorRefs = useRef(new Map<string, Editor>())
  const saveSequenceRef = useRef(0)
  const failedBlockRef = useRef<Block | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const bannerInputRef = useRef<HTMLInputElement>(null)
  const coverRequestRef = useRef(0)

  useEffect(() => {
    coverRequestRef.current += 1
    setIsBannerUploading(false)
    setBannerUploadError(null)
  }, [activePageId])

  const highlightBlockId = useSynixStore((state) => state.highlightBlockId)

  const slashCommands = useMemo<SlashCommand[]>(
    () => [
      {
        id: 'text',
        label: 'Text',
        description: 'Plain paragraph block',
        category: 'Basic blocks',
        icon: <PageIcon size={16} />,
        keywords: ['paragraph', 'body'],
      },
      {
        id: 'heading1',
        label: 'Heading 1',
        description: 'Large section heading',
        category: 'Basic blocks',
        icon: <PageIcon size={16} />,
        keywords: ['h1', 'title', 'large'],
      },
      {
        id: 'heading2',
        label: 'Heading 2',
        description: 'Medium section heading',
        category: 'Basic blocks',
        icon: <PageIcon size={16} />,
        keywords: ['h2', 'subtitle'],
      },
      {
        id: 'heading3',
        label: 'Heading 3',
        description: 'Small section heading',
        category: 'Basic blocks',
        icon: <PageIcon size={16} />,
        keywords: ['h3', 'subheading'],
      },
      {
        id: 'bullet',
        label: 'Bullet List',
        description: 'Unordered list',
        category: 'Lists',
        icon: <InboxIcon size={16} />,
        keywords: ['ul', 'list', 'bullets'],
      },
      {
        id: 'numbered',
        label: 'Numbered List',
        description: 'Ordered list',
        category: 'Lists',
        icon: <InboxIcon size={16} />,
        keywords: ['ol', 'list', 'numbers'],
      },
      {
        id: 'todo',
        label: 'To-do',
        description: 'Action checklist line',
        category: 'Lists',
        icon: <QuestsIcon size={16} />,
        keywords: ['task', 'checkbox', 'checklist'],
      },
      {
        id: 'quote',
        label: 'Quote',
        description: 'Indented quotation',
        category: 'Advanced blocks',
        icon: <GraphIcon size={16} />,
        keywords: ['blockquote', 'citation'],
      },
      {
        id: 'code',
        label: 'Code Block',
        description: 'Monospace code block',
        category: 'Advanced blocks',
        icon: <VaultIcon size={16} />,
        keywords: ['pre', 'snippet', 'monospace'],
      },
      {
        id: 'divider',
        label: 'Divider',
        description: 'Horizontal separator',
        category: 'Advanced blocks',
        icon: <PlusIcon size={16} />,
        keywords: ['rule', 'line', 'separator'],
      },
      {
        id: 'table',
        label: 'Table',
        description: 'Insert a 3 by 3 table',
        category: 'Media and data',
        icon: <TableIcon size={16} />,
        keywords: ['table', 'grid', 'spreadsheet', 'data', 'columns', 'rows'],
      },
      {
        id: 'quest',
        label: 'Private Quest',
        description: 'Review personal work linked to this Page',
        category: 'Connected work',
        icon: <QuestsIcon size={16} />,
        keywords: ['[]', 'task', 'private', 'quest'],
      },
      {
        id: 'image',
        label: 'Image',
        description: 'Upload or drag an image',
        category: 'Media and data',
        icon: <ImageIcon size={16} />,
        keywords: ['image', 'photo', 'picture', 'upload', 'embed'],
      },
    ].filter(command => command.id !== 'quest' || ownsBrowserVault),
    [ownsBrowserVault],
  )


  useEffect(() => {
    const openPage = (event: Event) => {
      const detail = (event as CustomEvent<{ pageId?: string; vaultId?: string }>).detail
      if (!detail?.pageId || !detail.vaultId) return
      navigate(`/workspace/${detail.vaultId}/page/${detail.pageId}`)
    }
    window.addEventListener('synapse-open-page', openPage)
    return () => window.removeEventListener('synapse-open-page', openPage)
  }, [navigate])

  const activePage = useMemo(
    () => pages.find((page) => page.id === activePageId) ?? null,
    [pages, activePageId],
  )

  const folderOptions = useMemo(
    () =>
      folders
        .filter((folder) => folder.vault_id === activeVaultId && !folder.is_deleted)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [activeVaultId, folders],
  )

  const activeFolderName = useMemo(() => {
    if (!activePage?.folder_id) return 'No folder'
    return folderOptions.find((folder) => folder.id === activePage.folder_id)?.name ?? 'Missing folder'
  }, [activePage, folderOptions])

  const pageBacklinks = useMemo(
    () => (activePage ? derivePageBacklinks(pages, blocks, activePage.id) : []),
    [activePage, blocks, pages],
  )

  const openBacklink = useCallback((pageId: string) => {
    if (!activeVaultId) return
    if (isDesktop()) setActivePage(pageId)
    navigate(`/workspace/${activeVaultId}/page/${pageId}`)
  }, [activeVaultId, navigate, setActivePage])

  const sortedBlocks = useMemo(
    () => getOrderedPageBlocks(blocks, activePageId),
    [blocks, activePageId],
  )

  // Ref so stable callbacks always see the latest sortedBlocks without depending on it
  const sortedBlocksRef = useRef(sortedBlocks)

  useEffect(() => {
    sortedBlocksRef.current = sortedBlocks
  }, [sortedBlocks])

  // Per-block debounce map — prevents hammering the backend on rapid type+blur cycles
  const pendingSync = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const pendingBlockSync = useRef(new Map<string, Block>())
  const navigationEdits = useRef(new Map<string, { edit: PendingPageEdit; generation: string }>())
  const checkpoints = useRef<PageEditCheckpoints | null>(null)
  const [checkpointState, setCheckpointState] = useState<CheckpointState>({ status: 'idle', error: null })
  const composingTitle = useRef(false)
  const composingBlocks = useRef(new Set<string>())
  const [isComposing, setIsComposing] = useState(false)
  const pendingTitleSaves = useRef(0)
  const navigationOwner = `page:${activePageId}`
  const blockWriter = useRef<(block: Block) => void>(() => undefined)
  useLayoutEffect(() => {
    if (isDesktop() || !activePageId || !activeVaultId) return
    const lease = browserDraftLease()
    if (!lease) return
    const instance = new PageEditCheckpoints(lease, activeVaultId, activePageId)
    checkpoints.current = instance
    setCheckpointState(instance.snapshot())
    const stop = instance.subscribe(() => { if (checkpoints.current === instance) setCheckpointState(instance.snapshot()) })
    return () => {
      stop(); instance.dispose()
      if (checkpoints.current === instance) checkpoints.current = null
    }
  }, [activePageId, activeVaultId])
  const publishNavigationEdits = useCallback(() => {
    if (!navigationWork || !activePageId || !activeVaultId) return
    if (!navigationEdits.current.size && !composingTitle.current && !composingBlocks.current.size) { navigationWork.remove(navigationOwner); return }
    navigationWork.set(navigationOwner, {
      generation: crypto.randomUUID(), label: 'Page edits',
      pause: paused => {
        for (const timer of pendingSync.current.values()) clearTimeout(timer)
        pendingSync.current.clear()
        if (!paused && !historyOpenRef.current) for (const [id, block] of pendingBlockSync.current) if (!composingBlocks.current.has(id)) pendingSync.current.set(id, setTimeout(() => {
          pendingBlockSync.current.delete(id); pendingSync.current.delete(id); blockWriter.current(block)
        }, 400))
      },
      keep: async () => {
        if (composingTitle.current || composingBlocks.current.size) throw new Error('Finish entering text before keeping this draft.')
        const selected = [...navigationEdits.current]
        const instance = checkpoints.current
        if (instance) await instance.keep(selected.map(([, entry]) => entry))
        else await keepPageEdits(activeVaultId, activePageId, selected.map(([, entry]) => entry.edit))
        if (selected.some(([id, entry]) => navigationEdits.current.has(id)
          && navigationEdits.current.get(id)?.generation !== entry.generation)) throw new Error('Your page changed. Review the latest edits before leaving.')
        for (const timer of pendingSync.current.values()) clearTimeout(timer)
        pendingSync.current.clear(); pendingBlockSync.current.clear()
        for (const [id] of selected) navigationEdits.current.delete(id)
      },
    })
  }, [navigationWork, activePageId, activeVaultId, navigationOwner])
  const trackNavigationEdit = useCallback((edit: PendingPageEdit) => {
    if (!navigationWork) return undefined
    const id = `${edit.entityType}:${String(edit.payload.id)}`
    const previous = navigationEdits.current.get(id)
    const generation = crypto.randomUUID()
    navigationEdits.current.set(id, { edit: { ...edit, baseline: previous?.edit.baseline ?? edit.baseline }, generation })
    const tracked = navigationEdits.current.get(id)
    if (tracked) checkpoints.current?.stage(tracked)
    setSaveState('unsaved')
    publishNavigationEdits()
    return generation
  }, [navigationWork, publishNavigationEdits])
  const acknowledgeNavigationEdit = useCallback((type: PendingPageEdit['entityType'], id: string, generation?: string) => {
    const key = `${type}:${id}`
    if (generation && navigationEdits.current.get(key)?.generation === generation) {
      void checkpoints.current?.acknowledge(type, id, generation)
      navigationEdits.current.delete(key); publishNavigationEdits()
    }
  }, [publishNavigationEdits])
  useEffect(() => () => {
    navigationWork?.remove(navigationOwner)
    navigationEdits.current.clear()
    composingTitle.current = false; composingBlocks.current.clear()
  }, [navigationWork, navigationOwner])

  const handleBlockComposition = useCallback((id: string, composing: boolean) => {
    if (composing) {
      composingBlocks.current.add(id)
      const timer = pendingSync.current.get(id)
      if (timer !== undefined) clearTimeout(timer)
      pendingSync.current.delete(id)
    } else {
      composingBlocks.current.delete(id)
      if (pendingBlockSync.current.has(id) && !navigationWork?.blocked && !historyOpenRef.current) {
        pendingSync.current.set(id, setTimeout(() => {
          const block = pendingBlockSync.current.get(id)
          pendingSync.current.delete(id); pendingBlockSync.current.delete(id)
          if (block) blockWriter.current(block)
        }, 400))
      }
    }
    setIsComposing(composingTitle.current || composingBlocks.current.size > 0)
    publishNavigationEdits()
  }, [publishNavigationEdits, navigationWork])

  // ── Stable callbacks (all hooks must be declared before the early return) ──

  const persistBlock = useCallback(
    async (block: Block) => {
      if (navigationWork?.blocked || historyOpenRef.current || composingBlocks.current.has(block.id)) { pendingBlockSync.current.set(block.id, block); return }
      const editGeneration = navigationEdits.current.get(`block:${block.id}`)?.generation
      const sequence = saveSequenceRef.current + 1
      saveSequenceRef.current = sequence
      setSaveState('saving')
      setSaveError(null)
      try {
        await upsertBlock(block)
        acknowledgeNavigationEdit('block', block.id, editGeneration)
        if (saveSequenceRef.current === sequence) {
          failedBlockRef.current = null
          setSaveState(navigationEdits.current.size ? 'unsaved' : 'saved')
        }
      } catch (error) {
        if (saveSequenceRef.current !== sequence) return
        const failure = errorFromUnknown(error, 'The block could not be saved.')
        failedBlockRef.current = block
        setSaveState('error')
        setSaveError(failure.message)
        toast('Your latest page edit was not saved. Retry after checking the connection.', 'error')
        void reportError(failure, undefined, crypto.randomUUID())
      }
    },
    [toast, upsertBlock, navigationWork, acknowledgeNavigationEdit],
  )
  useEffect(() => { blockWriter.current = block => { void persistBlock(block) } }, [persistBlock])

  const retryFailedSave = useCallback(() => {
    const failedBlock = failedBlockRef.current
    if (!failedBlock) return
    void persistBlock(failedBlock)
  }, [persistBlock])

  const handleUpdateBlock = useCallback(
    (block: Block, mode: BlockPersistMode = 'debounced') => {
      const baseline = useWorkspaceStore.getState().blocks.find(saved => saved.id === block.id) ?? block
      trackNavigationEdit({ entityType: 'block', baseline: { ...baseline }, payload: { ...block } })
      const prev = pendingSync.current.get(block.id)
      if (prev !== undefined) clearTimeout(prev)
      pendingBlockSync.current.set(block.id, block)
      if (navigationWork?.blocked || historyOpenRef.current || composingBlocks.current.has(block.id)) return
      if (mode === 'immediate') {
        const pendingBlock = pendingBlockSync.current.get(block.id) ?? block
        pendingSync.current.delete(block.id)
        pendingBlockSync.current.delete(block.id)
        void persistBlock(pendingBlock)
        return
      }
      pendingSync.current.set(
        block.id,
        setTimeout(() => {
          const pendingBlock = pendingBlockSync.current.get(block.id) ?? block
          void persistBlock(pendingBlock)
          pendingSync.current.delete(block.id)
          pendingBlockSync.current.delete(block.id)
        }, 400),
      )
    },
    [persistBlock, navigationWork, trackNavigationEdit],
  )

  const flushAllPendingBlocks = useCallback(() => {
    const pendingBlocks = Array.from(pendingBlockSync.current.values())
    for (const timer of pendingSync.current.values()) {
      clearTimeout(timer)
    }
    pendingSync.current.clear()
    pendingBlockSync.current.clear()
    for (const pendingBlock of pendingBlocks) {
      if (isDesktop()) void persistBlock(pendingBlock)
    }
  }, [persistBlock])

  useEffect(() => () => flushAllPendingBlocks(), [activePageId, flushAllPendingBlocks])

  const resetBlockDragState = useCallback(() => {
    setDraggedBlockId(null)
    setDragOverBlockId(null)
    setDragOverPosition('below')
  }, [])

  const commitBlockReorder = useCallback(
    (blockId: string, newRank: string) => {
      const pendingTimer = pendingSync.current.get(blockId)
      if (pendingTimer !== undefined) clearTimeout(pendingTimer)
      pendingSync.current.delete(blockId)

      const currentBlock = sortedBlocksRef.current.find((block) => block.id === blockId)
      const blockForUpdate = pendingBlockSync.current.get(blockId) ?? currentBlock
      pendingBlockSync.current.delete(blockId)
      if (!blockForUpdate || blockForUpdate.ordering_index === newRank) return

      void reorderBlock(blockForUpdate, newRank)
    },
    [reorderBlock],
  )

  const handleBlockDragStart = useCallback((blockId: string, event: DragEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(BLOCK_DRAG_MIME, blockId)
    event.dataTransfer.setData('text/plain', blockId)
    setDraggedBlockId(blockId)
    setDragOverBlockId(null)
    setDragOverPosition('below')
  }, [])

  const handleBlockDragOver = useCallback(
    (blockId: string, event: DragEvent<HTMLDivElement>) => {
      if (!draggedBlockId) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      if (blockId === draggedBlockId) {
        setDragOverBlockId(null)
        return
      }
      setDragOverBlockId(blockId)
      setDragOverPosition(getBlockDropPosition(event))
    },
    [draggedBlockId],
  )

  const handleBlockDragLeave = useCallback((blockId: string, event: DragEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return
    setDragOverBlockId((current) => (current === blockId ? null : current))
  }, [])

  const prepareBlockReorder = useCallback((blocks: Block[], blockId: string, insertIndex: number) => {
    try { return generateRankForInsertion(blocks, blockId, insertIndex) }
    catch (error) {
      const failure = errorFromUnknown(error, 'This block order needs review before moving it.')
      setSaveState('error'); setSaveError(failure.message); toast(failure.message, 'error')
      return null
    }
  }, [toast])

  const handleBlockDrop = useCallback(
    (targetBlockId: string, event: DragEvent<HTMLDivElement>) => {
      const droppedBlockId = event.dataTransfer.getData(BLOCK_DRAG_MIME) || draggedBlockId
      if (!droppedBlockId) {
        resetBlockDragState()
        return
      }

      event.preventDefault()
      event.stopPropagation()
      if (droppedBlockId === targetBlockId) {
        resetBlockDragState()
        return
      }

      const currentBlocks = sortedBlocksRef.current
      const draggedBlock = currentBlocks.find((block) => block.id === droppedBlockId)
      if (!draggedBlock) {
        resetBlockDragState()
        return
      }

      const targetIndex = currentBlocks
        .filter((block) => block.id !== droppedBlockId)
        .findIndex((block) => block.id === targetBlockId)
      if (targetIndex < 0) {
        resetBlockDragState()
        return
      }

      const targetPosition = dragOverBlockId === targetBlockId ? dragOverPosition : getBlockDropPosition(event)
      const insertIndex = targetPosition === 'above' ? targetIndex : targetIndex + 1
      const newRank = prepareBlockReorder(currentBlocks, droppedBlockId, insertIndex)
      if (newRank) commitBlockReorder(droppedBlockId, newRank)
      resetBlockDragState()
    },
    [commitBlockReorder, dragOverBlockId, dragOverPosition, draggedBlockId, resetBlockDragState, prepareBlockReorder],
  )

  const handleMoveBlock = useCallback(
    (blockId: string, direction: 'up' | 'down') => {
      const blocks = sortedBlocksRef.current
      const currentIndex = blocks.findIndex((block) => block.id === blockId)
      if (currentIndex < 0) return

      const insertIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
      if (insertIndex < 0 || insertIndex > blocks.length - 1) return

      const newRank = prepareBlockReorder(blocks, blockId, insertIndex)
      if (newRank) commitBlockReorder(blockId, newRank)
    },
    [commitBlockReorder, prepareBlockReorder],
  )

  const handleMoveBlockUp = useCallback(
    (blockId: string) => handleMoveBlock(blockId, 'up'),
    [handleMoveBlock],
  )

  const handleMoveBlockDown = useCallback(
    (blockId: string) => handleMoveBlock(blockId, 'down'),
    [handleMoveBlock],
  )

  const registerBlockEditor = useCallback((blockId: string, editor: Editor | null) => {
    if (editor) {
      blockEditorRefs.current.set(blockId, editor)
    } else {
      blockEditorRefs.current.delete(blockId)
    }
  }, [])

  const setBlockImageUploading = useCallback((blockId: string, isUploading: boolean) => {
    setUploadingImageBlockIds((current) => {
      const next = new Set(current)
      if (isUploading) {
        next.add(blockId)
      } else {
        next.delete(blockId)
      }
      return next
    })
  }, [])

  const setBlockImageError = useCallback((blockId: string, message: string | null) => {
    setBlockImageErrors((current) => {
      const next = new Map(current)
      if (message) {
        next.set(blockId, message)
      } else {
        next.delete(blockId)
      }
      return next
    })
  }, [])

  const persistEditorState = useCallback(
    (blockId: string, editor: Editor, blockType: string) => {
      const block = sortedBlocksRef.current.find((item) => item.id === blockId)
      if (!block) return
      handleUpdateBlock({
        ...block,
        block_type: blockType,
        content: JSON.stringify(editor.getJSON()),
      }, 'immediate')
    },
    [handleUpdateBlock],
  )

  const handleImageFile = useCallback(
    async (blockId: string, file: File) => {
      const validationError = validateImageFile(file)
      if (validationError) {
        setBlockImageError(blockId, validationError)
        toast(validationError, 'error')
        return
      }
      if (!activeVaultId) {
        const message = 'Select a vault before uploading an image.'
        setBlockImageError(blockId, message)
        toast(message, 'error')
        return
      }
      const editor = blockEditorRefs.current.get(blockId)
      if (!editor) {
        const message = 'The block editor is not ready for image insertion.'
        setBlockImageError(blockId, message)
        toast(message, 'error')
        return
      }

      setBlockImageUploading(blockId, true)
      setBlockImageError(blockId, null)
      try {
        const pageId = useWorkspaceStore.getState().activePageId
        if (!pageId) throw new Error('Select a page before uploading an image.')
        const src = await saveWorkspaceImage({ kind: 'pages', id: pageId, vaultId: activeVaultId }, file)
        if (useWorkspaceStore.getState().activePageId !== pageId || editor.isDestroyed ||
            !useWorkspaceStore.getState().blocks.some(block => block.id === blockId && !block.is_deleted)) return

        editor.chain().focus().setImage({ src, alt: file.name }).run()
        persistEditorState(blockId, editor, 'image')
        toast('Image added to the page.', 'success')
      } catch (error) {
        const message = formatUploadError(error, 'Failed to upload image.')
        setBlockImageError(blockId, message)
        toast(`Image upload failed: ${message}`, 'error')
      } finally {
        setBlockImageUploading(blockId, false)
      }
    },
    [activeVaultId, persistEditorState, setBlockImageError, setBlockImageUploading, toast],
  )

  const handleBannerFile = useCallback(
    async (file: File) => {
      if (isBannerUploading) return
      const validationError = validateImageFile(file)
      if (validationError) {
        setBannerUploadError(validationError)
        toast(validationError, 'error')
        return
      }
      if (!activeVaultId || !activePage) {
        const message = 'Select a page before uploading a cover image.'
        setBannerUploadError(message)
        toast(message, 'error')
        return
      }

      setIsBannerUploading(true)
      setBannerUploadError(null)
      const request = ++coverRequestRef.current
      try {
        const src = await saveWorkspaceImage({ kind: 'pages', id: activePage.id, vaultId: activeVaultId }, file)
        if (request !== coverRequestRef.current || useWorkspaceStore.getState().activePageId !== activePage.id) return
        await updatePageMeta(activePage.id, { banner_url: src })
        if (request === coverRequestRef.current) toast('Cover image updated.', 'success')
      } catch (error) {
        if (request !== coverRequestRef.current) return
        const message = formatUploadError(error, 'Failed to upload cover image.')
        setBannerUploadError(message)
        toast(`Cover upload failed: ${message}`, 'error')
      } finally {
        if (request === coverRequestRef.current) setIsBannerUploading(false)
      }
    },
    [activePage, activeVaultId, isBannerUploading, toast, updatePageMeta],
  )

  const closeSlashPaletteAndClear = useCallback(() => {
    setSlashState(null)
  }, [])

  const handleRemoveCover = async () => {
    if (!activePage || isBannerUploading) return
    setIsBannerUploading(true)
    setBannerUploadError(null)
    const request = ++coverRequestRef.current
    try {
      await updatePageMeta(activePage.id, { banner_url: null })
      if (request === coverRequestRef.current) toast('Cover removed.', 'success')
    } catch (error) {
      if (request !== coverRequestRef.current) return
      const message = formatUploadError(error, 'Could not remove cover. Try again.')
      setBannerUploadError(message)
      toast(message, 'error')
    } finally {
      if (request === coverRequestRef.current) setIsBannerUploading(false)
    }
  }

  const handleSlashCommand = useCallback(
    (command: SlashCommand) => {
      if (!slashState) return
      const editor = blockEditorRefs.current.get(slashState.blockId)
      if (!editor) return

      if (command.id === 'quest') {
        if (!ownsBrowserVault || !pageQuestLauncher.current) return
        editor.chain().focus().clearContent().setParagraph().run()
        persistEditorState(slashState.blockId, editor, 'text')
        setSlashState(null); pageQuestLauncher.current.open(editor.view.dom)
        return
      }

      applySlashCommandToEditor(editor, command.id)
      if (command.id === 'image') {
        setPendingImageBlockId(slashState.blockId)
        setSlashState(null)
        imageInputRef.current?.click()
        return
      }
      persistEditorState(slashState.blockId, editor, blockTypeForSlashCommand(command.id))
      setSlashState(null)
    },
    [persistEditorState, slashState, ownsBrowserVault],
  )

  const handleSlashStateChange = useCallback((state: SlashState | null) => {
    if (state?.query === '[]' && ownsBrowserVault && pageQuestLauncher.current) {
      const editor = blockEditorRefs.current.get(state.blockId)
      if (editor) {
        editor.chain().focus().clearContent().setParagraph().run()
        persistEditorState(state.blockId, editor, 'text')
        setSlashState(null); pageQuestLauncher.current.open(editor.view.dom)
        return
      }
    }
    setSlashState(state)
  }, [ownsBrowserVault, persistEditorState])

  const deleteBlockImmediately = useCallback(
    (blockId: string) => {
      const pendingTimer = pendingSync.current.get(blockId)
      if (pendingTimer !== undefined) clearTimeout(pendingTimer)
      pendingSync.current.delete(blockId)
      pendingBlockSync.current.delete(blockId)
      void deleteBlock(blockId)
    },
    [deleteBlock],
  )

  const handleDeleteBlock = useCallback((blockId: string) => {
    setPendingDeleteBlockId(blockId)
  }, [])

  const confirmDeleteBlock = useCallback(() => {
    if (!pendingDeleteBlockId) return
    deleteBlockImmediately(pendingDeleteBlockId)
    setPendingDeleteBlockId(null)
  }, [deleteBlockImmediately, pendingDeleteBlockId])

  const insertPageBlock = useCallback((before: string | null, after: string | null) => {
    if (!activePage) return
    const guard = workspaceSessionGuard(), pageId = activePage.id
    const failed = (error: unknown) => {
      try { guard() } catch { return }
      if (useWorkspaceStore.getState().activePageId !== pageId) return
      const failure = errorFromUnknown(error, 'The block could not be saved. Keep your work and check Recovery drafts.')
      setSaveState('error'); setSaveError(failure.message); toast(failure.message, 'error')
    }
    try {
      const timestamp = nowIso()
      void upsertBlock({
        id: crypto.randomUUID(), page_id: pageId, block_type: 'text', content: createEmptyDocJson(),
        content_hash: '', ordering_index: pageBlockRank(before, after), properties: null,
        hlc_timestamp: timestamp, is_deleted: false, created_at: timestamp, updated_at: timestamp,
      }).catch(failed)
    } catch (error) { failed(error) }
  }, [activePage, upsertBlock, toast])

  const handleAddBefore = useCallback((blockId: string) => {
    const blocks = sortedBlocksRef.current, index = blocks.findIndex(block => block.id === blockId)
    if (index >= 0) insertPageBlock(blocks[index - 1]?.ordering_index ?? null, blocks[index].ordering_index)
  }, [insertPageBlock])

  const handleAddAfter = useCallback((blockId: string) => {
    const blocks = sortedBlocksRef.current, index = blocks.findIndex(block => block.id === blockId)
    if (index >= 0) insertPageBlock(blocks[index].ordering_index, blocks[index + 1]?.ordering_index ?? null)
  }, [insertPageBlock])

  const handleAddBlock = useCallback(() => {
    insertPageBlock(sortedBlocksRef.current.at(-1)?.ordering_index ?? null, null)
  }, [insertPageBlock])

  const saveTitleIfChanged = useCallback(
    async (value: string) => {
      if (!activePage) return
      if (navigationWork?.blocked || historyOpenRef.current || composingTitle.current) return
      const normalized = value.trim()
      const editGeneration = navigationEdits.current.get(`page:${activePage.id}`)?.generation
      if (!normalized) { setSaveState('error'); setSaveError('Enter a page title before saving.'); return }
      if (normalized === activePage.title) {
        if (!pendingTitleSaves.current) {
          acknowledgeNavigationEdit('page', activePage.id, editGeneration)
          setSaveState(navigationEdits.current.size ? 'unsaved' : 'saved')
        }
        return
      }
      pendingTitleSaves.current++
      const sequence = saveSequenceRef.current + 1
      saveSequenceRef.current = sequence
      setSaveState('saving')
      setSaveError(null)
      try {
        await renamePage(activePage.id, normalized)
        acknowledgeNavigationEdit('page', activePage.id, editGeneration)
        if (saveSequenceRef.current === sequence) setSaveState(navigationEdits.current.size ? 'unsaved' : 'saved')
      } catch (error) {
        if (saveSequenceRef.current !== sequence) return
        const failure = errorFromUnknown(error, 'The page title could not be saved.')
        setSaveState('error')
        setSaveError(failure.message)
        toast(failure.message, 'error')
      } finally { pendingTitleSaves.current-- }
    },
    [activePage, renamePage, toast, navigationWork, acknowledgeNavigationEdit],
  )

  const handlePinnedChange = useCallback(
    (isPinned: boolean) => {
      if (!activePage || activePage.is_pinned === isPinned) return
      void setPagePinned(activePage.id, isPinned).catch(error => toast(errorFromUnknown(error, 'The pin could not be saved.').message, 'error'))
    },
    [activePage, setPagePinned, toast],
  )

  const handleFolderChange = useCallback(
    async (folderId: string) => {
      if (!activePage || folderMoveRequest.current?.pending) return
      const nextFolderId = folderId || null
      if (activePage.folder_id === nextFolderId) return
      const request = { pending: true }
      folderMoveRequest.current = request
      const guard = workspaceSessionGuard()
      const current = () => {
        if (folderMoveRequest.current !== request || useWorkspaceStore.getState().activePageId !== activePage.id) return false
        try { guard(); return true } catch { return false }
      }
      setIsMovingFolder(true)
      setFolderMoveError(null)
      let failed = false
      try {
        await movePage(activePage.id, nextFolderId)
      } catch (error) {
        if (current()) {
          failed = true
          setFolderMoveError(errorFromUnknown(error, 'The page could not be moved.').message)
        }
      } finally {
        request.pending = false
        if (current()) {
          setIsMovingFolder(false)
          if (failed) requestAnimationFrame(() => {
            if (current()) document.getElementById('page-folder-control')?.focus()
          })
        }
      }
    },
    [activePage, movePage],
  )

  const handleExcludeFromAiChange = useCallback(
    (excludeFromAi: boolean) => {
      if (!activePage || activePage.exclude_from_ai === excludeFromAi) return
      void updatePageMeta(activePage.id, { exclude_from_ai: excludeFromAi }).catch(error => toast(errorFromUnknown(error, 'The AI preference could not be saved.').message, 'error'))
    },
    [activePage, updatePageMeta, toast],
  )

  const openHistory = useCallback((trigger: HTMLElement | null) => {
    historyOpenRef.current = true
    for (const timer of pendingSync.current.values()) clearTimeout(timer)
    pendingSync.current.clear()
    historyReturnFocusRef.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setIsHistoryOpen(true)
  }, [])

  const closeHistory = useCallback(() => {
    if (!historyOpenRef.current) return
    historyOpenRef.current = false
    if (!navigationWork?.blocked) for (const [id, block] of pendingBlockSync.current) if (!composingBlocks.current.has(id)) {
      pendingSync.current.set(id, setTimeout(() => {
        pendingSync.current.delete(id); pendingBlockSync.current.delete(id); blockWriter.current(block)
      }, 400))
    }
    shouldRestoreHistoryFocusRef.current = true
    setIsHistoryOpen(false)
  }, [navigationWork])

  useEffect(() => {
    if (isHistoryOpen || !shouldRestoreHistoryFocusRef.current) return
    shouldRestoreHistoryFocusRef.current = false
    const frame = requestAnimationFrame(() => {
      const destination = historyReturnFocusRef.current
      if (destination && document.contains(destination)) destination.focus()
      else historyButtonRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [isHistoryOpen])

  // Early return must come after all hooks
  if (!activePage) {
    return (
      <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-1)] p-4 text-[var(--text-secondary)]">
        Select a page or create one
      </div>
    )
  }

  const pageEmoji = activePage.icon_emoji ?? activePage.emoji ?? DEFAULT_PAGE_EMOJI
  const bannerUrl = activePage.cover_image_url ?? activePage.banner_url ?? null

  return (
    <article className="page-document">
      <header className="page-document-toolbar">
        <div className="page-document-status">
        {saveState === 'error' && failedBlockRef.current ? (
          <button type="button" className="page-save-state is-error" onClick={retryFailedSave} title={saveError ?? 'Retry save'}>
            Not saved - Retry
          </button>
        ) : (
          <div className={`page-save-state is-${saveState}`} role="status" title={saveError ?? undefined}>
            {saveState === 'saving' ? 'Saving...' : saveState === 'unsaved' ? 'Unsaved changes' : saveState === 'error' ? 'Not saved' : 'Saved'}
          </div>
        )}
          {isComposing ? <div className="page-checkpoint-state" role="status">Input composition in progress.</div>
            : checkpointState.status !== 'idle' && <div className={`page-checkpoint-state${checkpointState.error ? ' is-error' : ''}`}
              role={checkpointState.error ? 'alert' : 'status'}>
              <span>{checkpointState.error ? 'Local recovery needs attention.' : checkpointState.status === 'pending'
                ? 'Updating local recovery...' : 'Draft kept on this device; not saved to your vault.'}</span>
              {checkpointState.error && <Button variant="ghost" size="sm" title={checkpointState.error}
                onPointerDown={event => { if (event.pointerType !== 'touch') event.preventDefault() }}
                onMouseDown={event => event.preventDefault()} onClick={() => { void checkpoints.current?.retry() }}>Retry local recovery</Button>}
            </div>}
        </div>
        <div className="page-document-actions">
          {ownsBrowserVault && <PageQuestLauncher key={`${userId}:${activeVaultId}:${activePage.id}`} ref={pageQuestLauncher} vaultId={activePage.vault_id} pageId={activePage.id} />}
          {ownsBrowserVault && activePage.vault_id === activeVaultId && <button type="button" className="page-toolbar-button"
            disabled={saveState !== 'saved' || isComposing || navigationWork?.blocked || navigationEdits.current.size > 0}
            onClick={event => setTemplateInsert({ page: activePage.id, trigger: event.currentTarget })}>
            <Plus size={16} aria-hidden="true" /> Insert template
          </button>}
          {ownsBrowserVault && activePage.vault_id === activeVaultId && templateInsert?.page === activePage.id
            && <InsertPageTemplateDialog key={`${activeVaultId}:${activePage.id}`} vault={activePage.vault_id}
              page={activePage.id} trigger={templateInsert.trigger}
              onClose={() => setTemplateInsert(null)} onInserted={async () => {
                invalidateBrowserEntities()
                await useWorkspaceStore.getState().loadBlocks()
              }} />}
          <button ref={historyButtonRef} type="button" className="page-toolbar-button" onMouseDown={event => event.preventDefault()} onClick={(event) => openHistory(event.currentTarget)}>
            <History size={16} aria-hidden="true" /> History
          </button>
          <button type="button" data-version-trigger className="page-toolbar-button" onClick={event => { event.currentTarget.focus(); versionReturnFocusRef.current = event.currentTarget; setIsFreezeOpen(true) }}>
            <Snowflake size={16} aria-hidden="true" /> Save version
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="page-icon-button" aria-label="More page actions"><MoreHorizontal size={18} /></button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="page-menu-content" sideOffset={6} align="end">
                <DropdownMenu.Item className="page-menu-item" onSelect={() => setIsMetadataPanelOpen(true)}>
                  <Settings size={15} aria-hidden="true" /> Page settings
                </DropdownMenu.Item>
                <DropdownMenu.Item className="page-menu-item" disabled={isBannerUploading} onSelect={() => bannerInputRef.current?.click()}>
                  <ImageLucide size={15} aria-hidden="true" /> {bannerUrl ? 'Replace cover' : 'Add cover'}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="page-menu-item" onSelect={(event) => openHistory(event.currentTarget instanceof HTMLElement ? event.currentTarget : null)}>
                  <History size={15} aria-hidden="true" /> Version history
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </header>

      {!bannerUrl && (isBannerUploading || bannerUploadError) && (
        <p className="page-image-feedback" role={bannerUploadError ? 'alert' : 'status'}>
          {bannerUploadError ?? 'Uploading cover...'}
        </p>
      )}

      {bannerUrl && (
        <div className="page-cover group" aria-busy={isBannerUploading}>
          <div className="relative h-full w-full">
            <img src={bannerUrl} alt="Page banner" className="h-full w-full object-cover" />
            <button
              type="button"
              onClick={() => void handleRemoveCover()}
              aria-label="Remove page cover"
              disabled={isBannerUploading}
              className="page-cover-remove"
            >
              <CloseIcon size={12} />
              Remove
            </button>
          </div>
        {(isBannerUploading || bannerUploadError) && (
          <div
            role={bannerUploadError ? 'alert' : 'status'}
            className={`absolute bottom-3 left-3 rounded-[var(--radius-sm)] border px-3 py-2 text-xs shadow-[var(--glow-panel)] ${
              bannerUploadError
                ? 'border-[var(--color-danger)] bg-[var(--bg-surface-2)] text-[var(--color-danger)]'
                : 'border-[var(--border-panel)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]'
            }`}
          >
            {bannerUploadError ?? 'Uploading cover...'}
          </div>
        )}
      </div>
      )}

      {isMetadataPanelOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setIsMetadataPanelOpen(false)} />
          <section
            className="page-settings-panel"
            aria-label="Page settings"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">Page settings</h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">{activeFolderName}</p>
              </div>
              <button
                type="button"
                onClick={() => setIsMetadataPanelOpen(false)}
                className="rounded-[var(--radius-sm)] p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
                aria-label="Close page settings"
              >
                <CloseIcon size={14} />
              </button>
            </div>

            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]">
                Folder
                <Select id="page-folder-control" ariaLabel="Page folder" value={activePage.folder_id ?? '__no_folder'}
                  busy={isMovingFolder} invalid={Boolean(folderMoveError)} describedBy="page-folder-feedback"
                  onValueChange={value => { void handleFolderChange(value === '__no_folder' ? '' : value) }}
                  options={[{ value: '__no_folder', label: 'No folder' }, ...folderOptions.map(folder => ({ value: folder.id, label: folder.name }))]} />
                <span id="page-folder-feedback" className="page-folder-feedback" role={folderMoveError ? 'alert' : 'status'}>
                  {folderMoveError ?? (isMovingFolder ? 'Moving page...' : '')}
                </span>
              </label>

              <label className="flex items-center justify-between gap-4 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2">
                <span>
                  <span className="block text-sm font-medium text-[var(--text-primary)]">Pinned</span>
                  <span className="block text-xs text-[var(--text-muted)]">Keep this page near the top of page lists.</span>
                </span>
                <input
                  type="checkbox"
                  checked={activePage.is_pinned}
                  onChange={(event) => handlePinnedChange(event.target.checked)}
                  className="h-4 w-4 accent-[var(--accent-blue-bright)]"
                />
              </label>

              <label className="flex items-center justify-between gap-4 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2">
                <span>
                  <span className="block text-sm font-medium text-[var(--text-primary)]">Exclude from AI</span>
                  <span className="block text-xs text-[var(--text-muted)]">Prevent this page from being used as AI context.</span>
                </span>
                <input
                  type="checkbox"
                  checked={activePage.exclude_from_ai}
                  onChange={(event) => handleExcludeFromAiChange(event.target.checked)}
                  className="h-4 w-4 accent-[var(--accent-blue-bright)]"
                />
              </label>

              <div className="grid grid-cols-2 gap-2 text-xs text-[var(--text-muted)]">
                <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2">
                  <span className="block font-medium text-[var(--text-secondary)]">Words</span>
                  <span>{activePage.word_count}</span>
                </div>
                <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2">
                  <span className="block font-medium text-[var(--text-secondary)]">Updated</span>
                  <span>{new Date(activePage.updated_at).toLocaleDateString()}</span>
                </div>
              </div>
              <div className="page-settings-tags">
                <h3>Tags</h3>
                <TagManager entityType="page" entityId={activePage.id} vaultId={activePage.vault_id} />
                {isDesktop() && <TagSuggestionBar pageId={activePage.id} vaultId={activePage.vault_id} />}
              </div>
            </div>
          </section>
        </>
      )}

      {/* Emoji + Title Row */}
      <div className="flex items-center gap-3 mt-4">
        <div className="relative">
          <button
            className="flex h-12 w-12 items-center justify-center text-4xl leading-none transition-opacity hover:opacity-80"
            aria-label="Change page emoji"
            onClick={() => setIsEmojiPickerOpen(!isEmojiPickerOpen)}
          >
            {pageEmoji}
          </button>
          {isEmojiPickerOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setIsEmojiPickerOpen(false)} />
              <div className="absolute left-0 top-14 z-40 grid w-[260px] grid-cols-6 gap-1 rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] p-2 shadow-[var(--glow-panel)]">
                {COMMON_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-xl transition-colors hover:bg-[var(--bg-surface-3)]"
                    onClick={() => { void updatePageMeta(activePage.id, { emoji }); setIsEmojiPickerOpen(false) }}
                  >
                    {emoji}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => { void updatePageMeta(activePage.id, { emoji: null }); setIsEmojiPickerOpen(false) }}
                  className="col-span-6 mt-1 rounded-[var(--radius-sm)] py-1 text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                >
                  Remove icon
                </button>
              </div>
            </>
          )}
        </div>
        <input
          key={activePage.id}
          aria-label="Page title"
          className="page-title-field min-w-0 flex-1 rounded-[var(--radius-md)] border border-transparent bg-transparent py-1 text-4xl font-bold font-ui text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-150 hover:border-[var(--border-default)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          defaultValue={activePage.title}
          placeholder="Untitled page"
          onChange={event => {
            if (composingTitle.current) return
            trackNavigationEdit({ entityType: 'page', baseline: { ...activePage }, payload: { ...activePage, title: event.currentTarget.value } })
            setSaveState('unsaved')
          }}
          onCompositionStart={() => { composingTitle.current = true; setIsComposing(true); publishNavigationEdits() }}
          onCompositionEnd={event => {
            composingTitle.current = false; setIsComposing(composingBlocks.current.size > 0)
            trackNavigationEdit({ entityType: 'page', baseline: { ...activePage }, payload: { ...activePage, title: event.currentTarget.value } })
          }}
          onBlur={(event) => void saveTitleIfChanged(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => handlePinnedChange(!activePage.is_pinned)}
          className={`inline-flex items-center gap-2 rounded-[var(--radius-pill)] border px-3 py-1.5 text-xs font-medium transition-colors ${
            activePage.is_pinned
              ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--text-primary)]'
              : 'border-[var(--border-panel)] bg-[var(--bg-surface-1)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]'
          }`}
          aria-pressed={activePage.is_pinned}
        >
          {activePage.is_pinned ? 'Pinned' : 'Pin'}
        </button>
        <button
          type="button"
          onClick={() => setIsMetadataPanelOpen(true)}
          className="inline-flex items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
        >
          {activeFolderName}
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={activePage.exclude_from_ai}
          onClick={() => handleExcludeFromAiChange(!activePage.exclude_from_ai)}
          className={`inline-flex items-center gap-2 rounded-[var(--radius-pill)] border px-3 py-1.5 text-xs font-medium transition-colors ${
            activePage.exclude_from_ai
              ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--text-primary)]'
              : 'border-[var(--border-panel)] bg-[var(--bg-surface-1)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              activePage.exclude_from_ai ? 'bg-[var(--accent-blue-bright)]' : 'bg-[var(--text-muted)]'
            }`}
            aria-hidden="true"
          />
          {activePage.exclude_from_ai ? 'AI excluded' : 'AI allowed'}
        </button>
      </div>

      <div className="flex flex-col gap-2 mt-4">
        {sortedBlocks.map((block) => (
          <BlockItem
            key={`${block.id}:${restoredDocumentGeneration}`}
            block={block}
            onUpdate={handleUpdateBlock}
            onComposition={handleBlockComposition}
            onDelete={handleDeleteBlock}
            onAddBefore={handleAddBefore}
            onAddAfter={handleAddAfter}
            onMoveUp={handleMoveBlockUp}
            onMoveDown={handleMoveBlockDown}
            onSlashStateChange={handleSlashStateChange}
            onEditorReady={registerBlockEditor}
            onImageFile={handleImageFile}
            onBlockDragStart={handleBlockDragStart}
            onBlockDragOver={handleBlockDragOver}
            onBlockDrop={handleBlockDrop}
            onBlockDragLeave={handleBlockDragLeave}
            onBlockDragEnd={resetBlockDragState}
            isHighlighted={highlightBlockId === block.id}
            isDragging={draggedBlockId === block.id}
            dragOverPosition={dragOverBlockId === block.id ? dragOverPosition : null}
            canMoveUp={sortedBlocks[0]?.id !== block.id}
            canMoveDown={sortedBlocks[sortedBlocks.length - 1]?.id !== block.id}
            isImageUploading={uploadingImageBlockIds.has(block.id)}
            imageError={blockImageErrors.get(block.id) ?? null}
          />
        ))}
      </div>

      <input
        ref={imageInputRef}
        type="file"
        accept={SUPPORTED_IMAGE_ACCEPT}
        aria-label="Choose page image"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0] ?? null
          const blockId = pendingImageBlockId
          event.currentTarget.value = ''
          setPendingImageBlockId(null)
          if (file && blockId) void handleImageFile(blockId, file)
        }}
      />
      <input
        ref={bannerInputRef}
        type="file"
        accept={SUPPORTED_IMAGE_ACCEPT}
        aria-label="Choose page cover"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0] ?? null
          event.currentTarget.value = ''
          if (file) void handleBannerFile(file)
        }}
      />

      {slashState && (
        <SlashCommandPalette
          commands={slashCommands}
          query={slashState.query}
          position={slashState.position}
          onSelect={handleSlashCommand}
          onClose={closeSlashPaletteAndClear}
        />
      )}

      <div className="flex flex-wrap gap-2 mt-2">
        <button
          className="w-fit rounded-[var(--radius-md)] border border-dashed border-[var(--border-panel)] px-4 py-2 text-[var(--text-secondary)] transition-all duration-150 hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)] active:scale-[0.98]"
          onClick={handleAddBlock}
        >
          + Add Block
        </button>
      </div>

      <section className="page-context-section">
        <button type="button" className="page-context-trigger" aria-expanded={isContextOpen} onClick={() => setIsContextOpen((open) => !open)}>
          <span>Related context</span>
          <span>{pageBacklinks.length} backlink{pageBacklinks.length === 1 ? '' : 's'}</span>
        </button>
        {isContextOpen && <div className="page-context-content">
          {ownsBrowserVault && activePage.vault_id === activeVaultId && <>
            <CollectionPageContext key={`${activeVaultId}:${activePage.id}`} vaultId={activePage.vault_id} pageId={activePage.id} />
            <DirectFilingSource key={activePage.id} vaultId={activePage.vault_id} targetId={activePage.id} kind="page" />
          </>}
          <BacklinksPanel backlinks={pageBacklinks} onOpenPage={openBacklink} />
          {ownsBrowserVault && activePage.vault_id === activeVaultId
            && <CanvasBacklinksPanel key={activePage.id} vaultId={activePage.vault_id} pageId={activePage.id} />}
          <KnowledgeGraphPanel entityType="page" entityId={activePage.id} vaultId={activePage.vault_id} />
          <RelatedNotesPanel pageId={activePage.id} vaultId={activePage.vault_id} />
        </div>}
      </section>

      {isHistoryOpen && (
        <VersionHistoryPanel
          pageId={activePage.id}
          pageTitle={activePage.title}
          vaultId={activePage.vault_id}
          onClose={closeHistory}
          restoreBlockedReason={saveState !== 'saved' || isComposing || pendingTitleSaves.current > 0
            ? 'Finish saving your Page edits before restoring a version. Close history to keep editing; recovery drafts are preserved.' : null}
          onBlocksRestored={() => setRestoredDocumentGeneration(generation => generation + 1)}
        />
      )}

      {(isFreezeOpen || resumedVersion) && (
        <FreezeDialog key={`${activePage.id}:${resumedVersion?.key ?? ''}:${resumedVersion?.generation ?? ''}`} pageId={activePage.id}
          previous={resumedVersion} returnFocus={versionReturnFocusRef.current ?? document.querySelector<HTMLElement>('[data-version-trigger]')}
          onClose={() => { setIsFreezeOpen(false); if (resumedVersion) onVersionFormClosed?.(resumedVersion) }} />
      )}

      {pendingDeleteBlockId && (
        <ConfirmDialog
          title="Delete this block?"
          body={`This block will be removed from "${activePage.title}".`}
          confirmLabel="Delete block"
          isDanger
          onCancel={() => setPendingDeleteBlockId(null)}
          onConfirm={confirmDeleteBlock}
        />
      )}

      {!isLocalVaultActive && <ActionItemDetector pageId={activePage.id} />}
    </article>
  )
}

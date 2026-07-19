import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { Extension, type Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { invoke } from '@tauri-apps/api/core'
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
import ConfirmDialog from './ConfirmDialog'
import SlashCommandPalette, { type SlashCommand } from './SlashCommandPalette'
import { useSynixStore } from '../store/synixStore'
import type { Block } from '../types/workspace'
import { derivePageBacklinks, useWorkspaceStore, type PageBacklink } from '../store/workspaceStore'
import { generateInitialRank, generateRankAfter, generateRankBefore, generateRankBetween } from '../utils/lexorank'
import { CloseIcon, GraphIcon, ImageIcon, InboxIcon, PageIcon, PlusIcon, QuestsIcon, TableIcon, VaultIcon } from './icons'
import { useToast } from './ui/toastContext'
import { reportError } from '../utils/telemetry'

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
  contentVisibility: 'auto',
  containIntrinsicSize: '152px',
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
            void workspace.openOrCreateWikilinkPage(vaultId, folderId, title).catch((error) => {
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

function createParagraphDoc(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  }
}

function createEmptyDocJson(): string {
  return JSON.stringify(createParagraphDoc(''))
}

function parseBlockContent(content: string): Record<string, unknown> {
  try {
    return JSON.parse(content) as Record<string, unknown>
  } catch {
    return createParagraphDoc(content)
  }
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

function DragHandleIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <circle cx="5" cy="4" r="1.1" fill="currentColor" />
      <circle cx="11" cy="4" r="1.1" fill="currentColor" />
      <circle cx="5" cy="8" r="1.1" fill="currentColor" />
      <circle cx="11" cy="8" r="1.1" fill="currentColor" />
      <circle cx="5" cy="12" r="1.1" fill="currentColor" />
      <circle cx="11" cy="12" r="1.1" fill="currentColor" />
    </svg>
  )
}

type BlockItemProps = {
  block: Block
  onUpdate: (block: Block, mode?: BlockPersistMode) => void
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

function generateRankForInsertion(orderedBlocks: Block[], movingBlockId: string, insertIndex: number): string | null {
  const movingBlock = orderedBlocks.find((block) => block.id === movingBlockId)
  if (!movingBlock) return null

  const remainingBlocks = orderedBlocks.filter((block) => block.id !== movingBlockId)
  const boundedInsertIndex = Math.max(0, Math.min(insertIndex, remainingBlocks.length))
  const beforeRank = remainingBlocks[boundedInsertIndex - 1]?.ordering_index ?? null
  const afterRank = remainingBlocks[boundedInsertIndex]?.ordering_index ?? null

  if (beforeRank === null && afterRank === null) return generateInitialRank()
  if (beforeRank === null) return generateRankBefore(afterRank)
  if (afterRank === null) return generateRankAfter(beforeRank)
  return generateRankBetween(beforeRank, afterRank)
}

const BlockItem = memo(function BlockItem({
  block,
  onUpdate,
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
  onUpdateRef.current = onUpdate
  latestBlock.current = block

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
    onBlur: ({ editor: currentEditor }) => {
      const serialized = JSON.stringify(currentEditor.getJSON())
      if (serialized !== latestBlock.current.content) {
        emitBlockUpdate({ ...latestBlock.current, content: serialized }, 'immediate')
      }
    },
    onSelectionUpdate: ({ editor: currentEditor }) => {
      setIsTableActive(currentEditor.isActive('table'))
    },
    onUpdate: ({ editor: currentEditor }) => {
      setIsTableActive(currentEditor.isActive('table'))
      const serialized = JSON.stringify(currentEditor.getJSON())
      if (serialized !== latestBlock.current.content) {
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
    if (!editor) return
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
      className={`group relative flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-1)] p-2 ${isDragging ? 'opacity-60' : ''}`}
      onDragOver={(event) => onBlockDragOver(block.id, event)}
      onDrop={(event) => onBlockDrop(block.id, event)}
      onDragLeave={(event) => onBlockDragLeave(block.id, event)}
      style={{
        ...BLOCK_CONTAINMENT_STYLE,
        transition: 'box-shadow 300ms ease, border-color 300ms ease',
        boxShadow: isHighlighted
          ? '0 0 16px var(--accent-blue-mid), 0 0 32px color-mix(in srgb, var(--accent-blue-mid) 40%, transparent)'
          : 'none',
        borderColor: isHighlighted ? 'var(--accent-blue-mid)' : undefined,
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
        className={`absolute -left-8 top-2 z-10 flex h-7 w-6 cursor-grab items-center justify-center rounded-[var(--radius-sm)] border border-transparent text-[var(--text-muted)] opacity-0 transition-all duration-150 hover:border-[var(--border-default)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)] active:cursor-grabbing group-hover:opacity-100 group-focus-within:opacity-100 ${isDragging ? 'opacity-100' : ''}`}
      >
        <DragHandleIcon size={16} />
      </button>
      <div className="flex items-center gap-1 opacity-70 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100">
        <select
          className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--accent)] focus:border-[var(--accent)] focus:text-[var(--text-primary)]"
          value={block.block_type}
          onChange={(event) => {
            const nextBlockType = event.target.value
            if (editor) {
              applyBlockTypeToEditor(editor, nextBlockType)
              persistCurrentEditor(nextBlockType)
              return
            }
            emitBlockUpdate({ ...latestBlock.current, block_type: nextBlockType }, 'immediate')
          }}
        >
          <option value="text">Text</option>
          <option value="heading_1">Heading 1</option>
          <option value="heading_2">Heading 2</option>
          <option value="heading_3">Heading 3</option>
          <option value="bulleted_list">Bullet List</option>
          <option value="numbered_list">Numbered List</option>
          <option value="quote">Quote</option>
          <option value="code">Code</option>
          <option value="divider">Divider</option>
          <option value="table">Table</option>
          <option value="image">Image</option>
        </select>
        <button
          className="group flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-transparent transition-all duration-200 hover:border-[var(--border-default)] hover:bg-[var(--surface-2)] active:scale-[0.95]"
          type="button"
          aria-label="Move block up"
          title="Move block up"
          disabled={!canMoveUp}
          onClick={() => onMoveUp(block.id)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`h-4 w-4 transition-colors duration-150 ${
              canMoveUp ? 'text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }`}
            aria-hidden="true"
          >
            <path d="m18 15-6-6-6 6" />
          </svg>
        </button>
        <button
          className="group flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-transparent transition-all duration-200 hover:border-[var(--border-default)] hover:bg-[var(--surface-2)] active:scale-[0.95]"
          type="button"
          aria-label="Move block down"
          title="Move block down"
          disabled={!canMoveDown}
          onClick={() => onMoveDown(block.id)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`h-4 w-4 transition-colors duration-150 ${
              canMoveDown ? 'text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }`}
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <button
          className="group flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-transparent transition-all duration-200 hover:border-[var(--border-default)] hover:bg-[var(--surface-2)] active:scale-[0.95]"
          type="button"
          aria-label="Add block before"
          onClick={() => onAddBefore(block.id)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-4 w-4 text-[var(--text-secondary)] transition-colors duration-150 group-hover:text-[var(--text-primary)]"
            aria-hidden="true"
          >
            <path d="m18 15-6-6-6 6" />
          </svg>
        </button>
        <button
          className="group flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-transparent transition-all duration-200 hover:border-[var(--border-default)] hover:bg-[var(--surface-2)] active:scale-[0.95]"
          type="button"
          aria-label="Add block after"
          onClick={() => onAddAfter(block.id)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-4 w-4 text-[var(--text-secondary)] transition-colors duration-150 group-hover:text-[var(--text-primary)]"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <button
          className="group flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-transparent transition-all duration-200 hover:border-[var(--border-default)] hover:bg-[var(--surface-2)] active:scale-[0.95]"
          type="button"
          aria-label="Delete block"
          onClick={() => onDelete(block.id)}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-4 w-4 text-[var(--text-secondary)] transition-colors duration-150 group-hover:text-[var(--text-primary)]"
            aria-hidden="true"
          >
            <path d="M3 6h18" />
            <path d="M8 6V4h8v2" />
            <path d="M19 6l-1 14H6L5 6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
          </svg>
        </button>
      </div>
      <div
        className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-0)] p-3"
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
  const [isOpen, setIsOpen] = useState(true)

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

export default function PageEditor() {
  const { toast } = useToast()
  const pages = useWorkspaceStore((state) => state.pages)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const blocks = useWorkspaceStore((state) => state.blocks)
  const activePageId = useWorkspaceStore((state) => state.activePageId)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeVault = useMemo(() => vaults.find((v) => v.id === activeVaultId), [vaults, activeVaultId])
  const isLocalVaultActive = activeVault?.vault_type === 'local'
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
  const [isFreezeOpen, setIsFreezeOpen] = useState(false)
  const loadGhostLinks = useSynixStore((state) => state.loadGhostLinks)

  const [isEmojiPickerOpen, setIsEmojiPickerOpen] = useState(false)
  const [isPageMenuOpen, setIsPageMenuOpen] = useState(false)
  const [isMetadataPanelOpen, setIsMetadataPanelOpen] = useState(false)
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
  const blockEditorRefs = useRef(new Map<string, Editor>())
  const imageInputRef = useRef<HTMLInputElement>(null)
  const bannerInputRef = useRef<HTMLInputElement>(null)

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
        id: 'image',
        label: 'Image',
        description: 'Upload or drag an image',
        category: 'Media and data',
        icon: <ImageIcon size={16} />,
        keywords: ['image', 'photo', 'picture', 'upload', 'embed'],
      },
    ],
    [],
  )

  useEffect(() => {
    if (activePageId) void loadGhostLinks(activePageId)
  }, [activePageId, loadGhostLinks])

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

  // ── Stable callbacks (all hooks must be declared before the early return) ──

  const handleUpdateBlock = useCallback(
    (block: Block, mode: BlockPersistMode = 'debounced') => {
      const prev = pendingSync.current.get(block.id)
      if (prev !== undefined) clearTimeout(prev)
      pendingBlockSync.current.set(block.id, block)
      if (mode === 'immediate') {
        const pendingBlock = pendingBlockSync.current.get(block.id) ?? block
        pendingSync.current.delete(block.id)
        pendingBlockSync.current.delete(block.id)
        void upsertBlock(pendingBlock)
        return
      }
      pendingSync.current.set(
        block.id,
        setTimeout(() => {
          const pendingBlock = pendingBlockSync.current.get(block.id) ?? block
          void upsertBlock(pendingBlock)
          pendingSync.current.delete(block.id)
          pendingBlockSync.current.delete(block.id)
        }, 400),
      )
    },
    [upsertBlock],
  )

  const flushAllPendingBlocks = useCallback(() => {
    const pendingBlocks = Array.from(pendingBlockSync.current.values())
    for (const timer of pendingSync.current.values()) {
      clearTimeout(timer)
    }
    pendingSync.current.clear()
    pendingBlockSync.current.clear()
    for (const pendingBlock of pendingBlocks) {
      void upsertBlock(pendingBlock)
    }
  }, [upsertBlock])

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
      const newRank = generateRankForInsertion(currentBlocks, droppedBlockId, insertIndex)
      if (newRank) commitBlockReorder(droppedBlockId, newRank)
      resetBlockDragState()
    },
    [commitBlockReorder, dragOverBlockId, dragOverPosition, draggedBlockId, resetBlockDragState],
  )

  const handleMoveBlock = useCallback(
    (blockId: string, direction: 'up' | 'down') => {
      const blocks = sortedBlocksRef.current
      const currentIndex = blocks.findIndex((block) => block.id === blockId)
      if (currentIndex < 0) return

      const insertIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
      if (insertIndex < 0 || insertIndex > blocks.length - 1) return

      const newRank = generateRankForInsertion(blocks, blockId, insertIndex)
      if (newRank) commitBlockReorder(blockId, newRank)
    },
    [commitBlockReorder],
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
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()))
        const src = await invoke<string>('save_image_to_vault', {
          vaultId: activeVaultId,
          fileName: file.name,
          bytes,
        })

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
      try {
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()))
        const src = await invoke<string>('save_image_to_vault', {
          vaultId: activeVaultId,
          fileName: file.name,
          bytes,
        })
        await updatePageMeta(activePage.id, { banner_url: src })
        toast('Cover image updated.', 'success')
      } catch (error) {
        const message = formatUploadError(error, 'Failed to upload cover image.')
        setBannerUploadError(message)
        toast(`Cover upload failed: ${message}`, 'error')
      } finally {
        setIsBannerUploading(false)
      }
    },
    [activePage, activeVaultId, toast, updatePageMeta],
  )

  const closeSlashPaletteAndClear = useCallback(() => {
    setSlashState(null)
  }, [])

  const handleSlashCommand = useCallback(
    (command: SlashCommand) => {
      if (!slashState) return
      const editor = blockEditorRefs.current.get(slashState.blockId)
      if (!editor) return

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
    [persistEditorState, slashState],
  )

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

  const handleAddBefore = useCallback(
    (blockId: string) => {
      if (!activePage) return
      const blocks = sortedBlocksRef.current
      const index = blocks.findIndex((b) => b.id === blockId)
      if (index < 0) return
      const prevRank = index > 0 ? blocks[index - 1].ordering_index : null
      const currentRank = blocks[index].ordering_index
      const timestamp = nowIso()
      void upsertBlock({
        id: crypto.randomUUID(),
        page_id: activePage.id,
        block_type: 'text',
        content: createEmptyDocJson(),
        content_hash: '',
        ordering_index: generateRankBetween(prevRank, currentRank),
        properties: null,
        hlc_timestamp: timestamp,
        is_deleted: false,
        created_at: timestamp,
        updated_at: timestamp,
      })
    },
    [activePage, upsertBlock],
  )

  const handleAddAfter = useCallback(
    (blockId: string) => {
      if (!activePage) return
      const blocks = sortedBlocksRef.current
      const index = blocks.findIndex((b) => b.id === blockId)
      if (index < 0) return
      const currentRank = blocks[index].ordering_index
      const nextRank = index < blocks.length - 1 ? blocks[index + 1].ordering_index : null
      const timestamp = nowIso()
      void upsertBlock({
        id: crypto.randomUUID(),
        page_id: activePage.id,
        block_type: 'text',
        content: createEmptyDocJson(),
        content_hash: '',
        ordering_index: generateRankBetween(currentRank, nextRank),
        properties: null,
        hlc_timestamp: timestamp,
        is_deleted: false,
        created_at: timestamp,
        updated_at: timestamp,
      })
    },
    [activePage, upsertBlock],
  )

  const handleAddBlock = useCallback(() => {
    if (!activePage) return
    const blocks = sortedBlocksRef.current
    const lastBlock = blocks[blocks.length - 1]
    const timestamp = nowIso()
    void upsertBlock({
      id: crypto.randomUUID(),
      page_id: activePage.id,
      block_type: 'text',
      content: createEmptyDocJson(),
      content_hash: '',
      ordering_index: lastBlock ? generateRankAfter(lastBlock.ordering_index) : generateInitialRank(),
      properties: null,
      hlc_timestamp: timestamp,
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    })
  }, [activePage, upsertBlock])

  const saveTitleIfChanged = useCallback(
    async (value: string) => {
      if (!activePage) return
      const normalized = value.trim()
      if (!normalized || normalized === activePage.title) return
      await renamePage(activePage.id, normalized)
    },
    [activePage, renamePage],
  )

  const handlePinnedChange = useCallback(
    (isPinned: boolean) => {
      if (!activePage || activePage.is_pinned === isPinned) return
      void setPagePinned(activePage.id, isPinned)
    },
    [activePage, setPagePinned],
  )

  const handleFolderChange = useCallback(
    (folderId: string) => {
      if (!activePage) return
      const nextFolderId = folderId || null
      if (activePage.folder_id === nextFolderId) return
      void movePage(activePage.id, nextFolderId)
    },
    [activePage, movePage],
  )

  const handleExcludeFromAiChange = useCallback(
    (excludeFromAi: boolean) => {
      if (!activePage || activePage.exclude_from_ai === excludeFromAi) return
      void updatePageMeta(activePage.id, { exclude_from_ai: excludeFromAi })
    },
    [activePage, updatePageMeta],
  )

  const showDeferredToolbarAction = useCallback(
    (action: string) => {
      toast(`${action} is planned for a later S04 block.`, 'info')
    },
    [toast],
  )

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
    <div className="relative flex flex-col gap-4">
      {/* Floating Toolbar Pill */}
      <div className="fixed top-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-3 py-1.5 shadow-[var(--glow-panel)]">
        <button
          className="group flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-surface-3)]"
          onClick={() => setIsHistoryOpen(true)}
          title="History"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 transition-colors group-hover:stroke-[var(--accent-blue-bright)]">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </button>
        <button
          className="group flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-surface-3)]"
          onClick={() => showDeferredToolbarAction('Document tools')}
          title="Document"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 transition-colors group-hover:stroke-[var(--accent-blue-bright)]">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="16" y1="13" x2="8" y2="13" />
            <line x1="16" y1="17" x2="8" y2="17" />
            <polyline points="10 9 9 9 8 9" />
          </svg>
        </button>
        <button
          className="group flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-surface-3)]"
          onClick={() => showDeferredToolbarAction('Attachments')}
          title="Attach"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 transition-colors group-hover:stroke-[var(--accent-blue-bright)]">
            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        </button>
        <button
          className="group flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-surface-3)]"
          onClick={() => showDeferredToolbarAction('Voice recording')}
          title="Record"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--text-secondary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 transition-colors group-hover:stroke-[var(--accent-blue-bright)]">
            <circle cx="12" cy="12" r="10" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
      </div>

      {/* Snowflake FAB */}
      <button
        className="fixed top-3 right-6 z-50 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-[var(--text-primary)] shadow-[var(--glow-blue)] transition-transform hover:scale-105 active:scale-95"
        onClick={() => setIsFreezeOpen(true)}
        title="Freeze Version"
      >
        <span className="text-xl">❄</span>
      </button>

      {/* Banner */}
      <div className="group relative -mx-4 -mt-4 h-[180px] overflow-hidden bg-[var(--bg-surface-1)]" aria-busy={isBannerUploading}>
        {bannerUrl ? (
          <div className="relative h-full w-full">
            <img src={bannerUrl} alt="Page banner" className="h-full w-full object-cover" />
            <button
              type="button"
              onClick={() => void updatePageMeta(activePage.id, { banner_url: null })}
              disabled={isBannerUploading}
              className="absolute right-3 top-3 hidden items-center gap-1 rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs text-[var(--text-secondary)] shadow-[var(--glow-panel)] transition-colors hover:text-[var(--text-primary)] group-hover:flex"
            >
              <CloseIcon size={12} />
              Remove
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => bannerInputRef.current?.click()}
            disabled={isBannerUploading}
            className="flex h-full w-full items-center justify-center bg-gradient-to-b from-[var(--bg-surface-2)] to-[var(--bg-surface-1)] text-xs text-[var(--text-muted)] opacity-0 transition-opacity hover:text-[var(--text-secondary)] group-hover:opacity-100 disabled:cursor-wait"
          >
            {isBannerUploading ? 'Uploading cover...' : '+ Add cover'}
          </button>
        )}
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

      {/* Page Overlay Menu */}
      <div className="absolute right-0 top-[196px] z-40">
        <button
          className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
          onClick={() => setIsPageMenuOpen(!isPageMenuOpen)}
          aria-label="Open page menu"
          aria-expanded={isPageMenuOpen}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
            <circle cx="12" cy="12" r="1" />
            <circle cx="12" cy="5" r="1" />
            <circle cx="12" cy="19" r="1" />
          </svg>
        </button>
        {isPageMenuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setIsPageMenuOpen(false)} />
            <div className="absolute right-0 top-10 z-40 flex w-40 flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] shadow-[var(--glow-panel)]">
              <button
                className="px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-2)]"
                onClick={() => { setIsPageMenuOpen(false); setIsMetadataPanelOpen(true) }}
              >
                Page settings
              </button>
              <button
                className="px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-2)]"
                onClick={() => { setIsPageMenuOpen(false); setIsHistoryOpen(true) }}
              >
                History
              </button>
            </div>
          </>
        )}
      </div>

      {isMetadataPanelOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setIsMetadataPanelOpen(false)} />
          <section
            className="absolute right-0 top-[240px] z-50 w-[min(360px,calc(100vw-2rem))] rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-4 shadow-[var(--glow-panel)]"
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
                <select
                  value={activePage.folder_id ?? ''}
                  onChange={(event) => handleFolderChange(event.target.value)}
                  className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue-bright)]"
                >
                  <option value="">No folder</option>
                  {folderOptions.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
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
          className="flex-1 rounded-[var(--radius-md)] border border-transparent bg-transparent py-1 text-4xl font-bold font-ui text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-150 hover:border-[var(--border-default)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          defaultValue={activePage.title}
          placeholder="Untitled page"
          onBlur={(event) => void saveTitleIfChanged(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
        />
      </div>

      <TagManager entityType="page" entityId={activePage.id} vaultId={activePage.vault_id} />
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
      <TagSuggestionBar pageId={activePage.id} vaultId={activePage.vault_id} />
      <BacklinksPanel backlinks={pageBacklinks} onOpenPage={setActivePage} />

      <div className="flex flex-col gap-2 mt-4">
        {sortedBlocks.map((block) => (
          <BlockItem
            key={block.id}
            block={block}
            onUpdate={handleUpdateBlock}
            onDelete={handleDeleteBlock}
            onAddBefore={handleAddBefore}
            onAddAfter={handleAddAfter}
            onMoveUp={handleMoveBlockUp}
            onMoveDown={handleMoveBlockDown}
            onSlashStateChange={setSlashState}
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

      <KnowledgeGraphPanel entityType="page" entityId={activePage.id} vaultId={activePage.vault_id} />
      <RelatedNotesPanel pageId={activePage.id} vaultId={activePage.vault_id} />

      {isHistoryOpen && (
        <VersionHistoryPanel
          pageId={activePage.id}
          pageTitle={activePage.title}
          vaultId={activePage.vault_id}
          onClose={() => setIsHistoryOpen(false)}
        />
      )}

      {isFreezeOpen && (
        <FreezeDialog pageId={activePage.id} onClose={() => setIsFreezeOpen(false)} />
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
    </div>
  )
}

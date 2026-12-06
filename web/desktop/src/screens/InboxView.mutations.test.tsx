import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import InboxView from './InboxView'
import { useAuthStore } from '../store/authStore'
import { useCaptureStore } from '../store/captureStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useTagStore } from '../store/tagStore'
import type { CaptureItem, Vault } from '../types/workspace'

vi.mock('../platform/invoke', () => ({ invoke: vi.fn(async () => []) }))
vi.mock('../components/CaptureEditorDialog', () => ({ default: () => null }))

const stamp = { hlc_timestamp: '1790000000000:000000:qa', is_deleted: false,
  created_at: '2026-10-12T00:00:00Z', updated_at: '2026-10-12T00:00:00Z' }
const vault = (id: string): Vault => ({ ...stamp, id, user_id: 'qa', name: id, vault_type: 'cloud', icon_emoji: null })
const capture: CaptureItem = { ...stamp, id: 'note', user_id: 'qa', vault_id: 'first', title: 'Saved capture',
  body: 'Original content', source: 'manual', is_pinned: false, is_triaged: false, triaged_to_type: null, triaged_to_id: null }
const archive = vi.fn<(id: string, baseline?: CaptureItem) => Promise<void>>(async () => undefined)
const update = vi.fn<(item: CaptureItem, baseline?: CaptureItem) => Promise<CaptureItem>>(async item => item)
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
function open() { return render(<MemoryRouter><InboxView /></MemoryRouter>) }
async function deletion() {
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Saved capture' }))
  return screen.getByRole('dialog', { name: 'Delete \u201cSaved capture\u201d?' })
}

beforeEach(() => {
  archive.mockReset().mockResolvedValue(undefined)
  update.mockReset().mockImplementation(async item => item)
  useAuthStore.setState({ user: { id: 'qa', name: 'QA', email: 'qa@example.test' }, isAuthenticated: true, isLocked: false })
  useWorkspaceStore.setState({ activeVaultId: 'first', vaults: [vault('first'), vault('second')] })
  useCaptureStore.setState({ captures: [capture, { ...capture, id: 'other', title: 'Other capture' }],
    loadCaptures: vi.fn(async () => undefined), archiveCapture: archive, updateCapture: update,
    isOverlayOpen: false, searchQuery: '', viewMode: 'grid' })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks()
  useCaptureStore.setState(useCaptureStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  useTagStore.setState(useTagStore.getInitialState(), true)
})

describe('Inbox mutation feedback ownership', () => {
  it('retires an unavailable tag filter even when the old link remains', async () => {
    useTagStore.setState({
      tags: [{ ...stamp, id: 'tag', vault_id: 'first', name: 'Calibration', color: null, icon_emoji: null }],
      entityTags: [{ ...stamp, id: 'link', tag_id: 'tag', entity_type: 'q_card', entity_id: capture.id }],
      loadTags: vi.fn(async () => undefined),
      loadEntityTagsByTag: vi.fn(async () => undefined),
    })
    open()
    const filter = screen.getByRole('combobox', { name: /^Tag$/ })
    fireEvent.change(filter, { target: { value: 'tag' } })
    expect(await screen.findByRole('button', { name: 'Open Saved capture' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Open Other capture' })).toBeNull()
    act(() => useTagStore.setState({ tags: [] }))
    expect(screen.getByRole('heading', { name: 'Tag unavailable' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Open Saved capture' })).toBeNull()
    fireEvent.change(filter, { target: { value: '' } })
    expect(await screen.findByRole('button', { name: 'Open Saved capture' })).toBeVisible()
  })

  it('keeps deletion failures inside the focused dialog and retries the original baseline', async () => {
    archive.mockRejectedValueOnce(new Error('Capture service unavailable'))
    open(); const dialog = await deletion()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete capture' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Capture service unavailable')
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(within(dialog).getByRole('button', { name: 'Delete capture' })).toBeEnabled()
    await act(async () => useCaptureStore.setState({ captures: [{ ...capture, title: 'Newer server content' }] }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete capture' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(archive.mock.calls).toEqual([[capture.id, capture], [capture.id, capture]])
  })
  it('blocks rapid duplicate deletion, Escape and outside dismissal until acknowledgment', async () => {
    const pending = deferred<void>(); archive.mockReturnValueOnce(pending.promise)
    open(); const dialog = await deletion(), confirm = within(dialog).getByRole('button', { name: 'Delete capture' })
    fireEvent.click(confirm); fireEvent.click(confirm)
    expect(archive).toHaveBeenCalledOnce()
    expect(confirm).toBeDisabled(); expect(confirm).toHaveAttribute('aria-busy', 'true')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    fireEvent.click(dialog.parentElement!)
    expect(screen.getByRole('dialog')).toBe(dialog)
    await act(async () => pending.resolve())
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('returns cancellation focus to the explicit pointer origin', async () => {
    open(); const origin = await screen.findByRole('button', { name: 'Delete Saved capture' })
    const dialog = await deletion()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(origin).toHaveFocus())
    expect(archive).not.toHaveBeenCalled()
  })
  it('returns confirmed deletion focus to search if its row disappeared', async () => {
    archive.mockImplementationOnce(async () => { useCaptureStore.setState({ captures: [] }) })
    open(); const dialog = await deletion()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete capture' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Search captures' })).toHaveFocus())
  })
  it.each(['account', 'lock', 'vault'] as const)('retires an open deletion and late feedback on %s change', async transition => {
    const pending = deferred<void>(); archive.mockReturnValueOnce(pending.promise)
    open(); const dialog = await deletion()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete capture' }))
    await act(async () => {
      if (transition === 'account') useAuthStore.setState({ user: { id: 'other', name: 'Other', email: 'other@example.test' } })
      else if (transition === 'lock') useAuthStore.setState({ isLocked: true })
      else useWorkspaceStore.setState({ activeVaultId: 'second' })
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => pending.reject(new Error('Private old deletion error')))
    expect(screen.queryByText('Private old deletion error')).toBeNull()
  })
  it('a retired pin cannot release a new vault operation or show old errors', async () => {
    const first = deferred<CaptureItem>(), second = deferred<CaptureItem>()
    update.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    open(); const pin = await screen.findByRole('button', { name: 'Pin Saved capture' })
    fireEvent.click(pin); fireEvent.click(pin)
    expect(update).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Pin Other capture' })).toBeDisabled()
    await act(async () => {
      useWorkspaceStore.setState({ activeVaultId: 'second' })
      useCaptureStore.setState({ captures: [{ ...capture, id: 'second-note', vault_id: 'second', title: 'Second vault note' }] })
    })
    const next = screen.getByRole('button', { name: 'Pin Second vault note' })
    fireEvent.click(next)
    await act(async () => first.reject(new Error('Private old pin error')))
    expect(next).toBeDisabled(); expect(next).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText('Private old pin error')).toBeNull()
    await act(async () => second.resolve({ ...capture, id: 'second-note', vault_id: 'second' }))
    expect(next).toBeEnabled()
    expect(update.mock.calls[0][1]).toEqual(capture)
  })
  it('shows a current pin failure and restores available row actions', async () => {
    update.mockRejectedValueOnce(new Error('Pin could not be confirmed'))
    open(); fireEvent.click(await screen.findByRole('button', { name: 'Pin Saved capture' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Pin could not be confirmed')
    expect(screen.getByRole('button', { name: 'Delete Saved capture' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Pin Other capture' })).toBeEnabled()
  })
})

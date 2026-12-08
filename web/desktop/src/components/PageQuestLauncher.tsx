import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import PageQuestEditor from './PageQuestEditor'
import { CheckSquare } from './ui/icons'

export type PageQuestLauncherHandle = { open: (trigger: HTMLElement) => void }

const PageQuestLauncher = forwardRef<PageQuestLauncherHandle, { vaultId: string; pageId: string }>(function PageQuestLauncher({ vaultId, pageId }, ref) {
  const [open, setOpen] = useState(false), [previous, setPrevious] = useState<RecoveryDraft | undefined>()
  const [returnFocus, setReturnFocus] = useState<HTMLElement | null>(null)
  const mounted = useRef(true)
  const navigate = useNavigate()
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const close = useCallback(() => { setOpen(false); setPrevious(undefined) }, [])
  const show = useCallback((element: HTMLElement) => { setReturnFocus(element); setPrevious(undefined); setOpen(true) }, [])
  useImperativeHandle(ref, () => ({ open: show }), [show])
  return <>
    <button type="button" className="page-toolbar-button" onClick={event => show(event.currentTarget)}><CheckSquare size={16} aria-hidden="true" />Private Quest</button>
    {open && <PageQuestEditor key={previous ? `${previous.key}:${previous.generation}` : 'new'} vaultId={vaultId} pageId={pageId}
      previous={previous} returnFocus={returnFocus} onClose={close} onResumeDraft={setPrevious} onSaved={async result => {
        const guard = browserSessionGuard()
        await useQuestStore.getState().loadQuestWorkspace(vaultId)
        guard()
        if (!mounted.current || useWorkspaceStore.getState().activeVaultId !== vaultId) return
        if (useQuestStore.getState().workspaceLoads[vaultId]?.status !== 'ready') throw new Error('The saved Quest workspace could not be refreshed.')
        useQuestStore.getState().setActiveQuestId(result.saved.id)
        close(); navigate(`/workspace/${vaultId}/quests`)
      }} />}
  </>
})
export default PageQuestLauncher

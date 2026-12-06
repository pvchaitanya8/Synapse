import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { browserSessionGuard } from '../platform/browserSession'
import QuestUndoReview from './QuestUndoReview'
import { useToast } from './ui/toastContext'

/** One ordinary-workspace undo review, shared by list, detail and board actions. */
export default function QuestUndoHost() {
  const { toast } = useToast()
  const id = useQuestStore(state => state.undoQuestId)
  const quest = useQuestStore(state => state.quests.find(row => row.id === id && !row.is_deleted))
  const vaultId = useWorkspaceStore(state => state.activeVaultId)
  if (!id || !quest || quest.vault_id !== vaultId) return null
  return <QuestUndoReview key={id} questId={id} vaultId={quest.vault_id} title={quest.title}
    onClose={() => useQuestStore.getState().setUndoQuestId(null)} onSaved={async () => {
      const guard = browserSessionGuard()
      await useQuestStore.getState().loadQuests(quest.vault_id)
      guard()
      toast('Completion undone', 'success')
      useQuestStore.getState().setUndoQuestId(null)
    }} />
}

import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { useQuestStore } from '../store/questStore'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { QuestsStackParams } from '../navigation/AppNavigator'
import type { Quest } from '../types/workspace'
import type { QuestAiProposalAction } from '../api/endpoints'

type Props = NativeStackScreenProps<QuestsStackParams, 'QuestDetail'>

const STATUSES: Quest['status'][] = ['backlog', 'todo', 'in_progress', 'done']
const PRIORITIES: Quest['priority'][] = ['none', 'low', 'medium', 'high', 'urgent']
const ENERGY_LEVELS: Array<NonNullable<Quest['energy_level']>> = ['low', 'medium', 'high']
const RECURRENCE_OPTIONS = [
  { label: 'None', value: null },
  { label: 'Daily', value: 'FREQ=DAILY' },
  { label: 'Weekdays', value: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' },
  { label: 'Weekly', value: 'FREQ=WEEKLY' },
  { label: 'Monthly', value: 'FREQ=MONTHLY' },
] as const

function humanize(value: string) {
  return value.replace('_', ' ')
}

export default function QuestDetailScreen({ route, navigation }: Props) {
  const { questId } = route.params
  const currentQuest = useQuestStore((s) => s.currentQuest)
  const myDayIds = useQuestStore((s) => s.myDayIds)
  const loadQuestDetail = useQuestStore((s) => s.loadQuestDetail)
  const updateQuest = useQuestStore((s) => s.updateQuest)
  const deleteQuest = useQuestStore((s) => s.deleteQuest)
  const completeQuest = useQuestStore((s) => s.completeQuest)
  const toggleQuestStar = useQuestStore((s) => s.toggleQuestStar)
  const setQuestMyDay = useQuestStore((s) => s.setQuestMyDay)
  const createSubtask = useQuestStore((s) => s.createSubtask)
  const toggleSubtask = useQuestStore((s) => s.toggleSubtask)
  const deleteSubtask = useQuestStore((s) => s.deleteSubtask)
  const requestQuestAiProposals = useQuestStore((s) => s.requestQuestAiProposals)
  const acceptQuestAiProposal = useQuestStore((s) => s.acceptQuestAiProposal)
  const [newSubtask, setNewSubtask] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftStartDate, setDraftStartDate] = useState('')
  const [draftDueDate, setDraftDueDate] = useState('')
  const [draftCategory, setDraftCategory] = useState('')
  const [draftIcon, setDraftIcon] = useState('')
  const [draftEstimate, setDraftEstimate] = useState('')
  const [draftPriority, setDraftPriority] = useState<Quest['priority']>('none')
  const [draftEnergy, setDraftEnergy] = useState<Quest['energy_level']>(null)
  const [draftRrule, setDraftRrule] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [aiSummary, setAiSummary] = useState<string | null>(null)
  const [aiActions, setAiActions] = useState<QuestAiProposalAction[]>([])
  const [aiBusyIntent, setAiBusyIntent] = useState<string | null>(null)

  const quest = currentQuest?.quest.id === questId ? currentQuest.quest : null
  const subtasks = currentQuest?.quest.id === questId ? currentQuest.subtasks : []
  const isMyDay = myDayIds.includes(questId)

  useEffect(() => {
    void loadQuestDetail(questId)
  }, [questId, loadQuestDetail])

  useEffect(() => {
    if (!quest) return
    setDraftTitle(quest.title)
    setDraftDescription(quest.description ?? '')
    setDraftStartDate(quest.start_date ?? '')
    setDraftDueDate(quest.due_date ?? '')
    setDraftCategory(quest.category ?? '')
    setDraftIcon(quest.icon_emoji ?? '')
    setDraftEstimate(quest.estimate_minutes === null ? '' : String(quest.estimate_minutes))
    setDraftPriority(quest.priority)
    setDraftEnergy(quest.energy_level)
    setDraftRrule(quest.rrule)
    navigation.setOptions({ title: quest.title })
  }, [navigation, quest])

  const handleSave = async () => {
    if (!quest || !draftTitle.trim()) return
    setIsSaving(true)
    try {
      await updateQuest(questId, {
        title: draftTitle.trim(),
        description: draftDescription.trim() || null,
        priority: draftPriority,
        start_date: draftStartDate.trim() || null,
        due_date: draftDueDate.trim() || null,
        category: draftCategory.trim() || null,
        icon_emoji: draftIcon.trim() || null,
        estimate_minutes: draftEstimate.trim() ? Number(draftEstimate.trim()) : null,
        energy_level: draftEnergy,
        rrule: draftRrule,
      })
    } catch (error) {
      Alert.alert('Save failed', String(error))
    } finally {
      setIsSaving(false)
    }
  }

  const handleStatusChange = async (status: Quest['status']) => {
    try {
      await updateQuest(questId, { status })
    } catch (error) {
      Alert.alert('Update failed', String(error))
    }
  }

  const handleComplete = async () => {
    if (!quest) return
    try {
      await completeQuest(questId, quest.status !== 'done')
    } catch (error) {
      Alert.alert('Update failed', String(error))
    }
  }

  const handleStar = async () => {
    try {
      await toggleQuestStar(questId)
    } catch (error) {
      Alert.alert('Update failed', String(error))
    }
  }

  const handleMyDay = async () => {
    try {
      await setQuestMyDay(questId, !isMyDay)
    } catch (error) {
      Alert.alert('Update failed', String(error))
    }
  }

  const handleAddSubtask = async () => {
    if (!newSubtask.trim()) return
    try {
      await createSubtask(questId, newSubtask.trim())
      setNewSubtask('')
    } catch (error) {
      Alert.alert('Subtask failed', String(error))
    }
  }

  const handleDelete = () => {
    Alert.alert('Delete quest?', 'This removes the quest from the active mobile list.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await deleteQuest(questId)
              navigation.goBack()
            } catch (error) {
              Alert.alert('Delete failed', String(error))
            }
          })()
        },
      },
    ])
  }

  const handleDeleteSubtask = (subtaskId: string, title: string) => {
    Alert.alert('Delete subtask?', `Delete "${title}" from this quest?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await deleteSubtask(subtaskId)
            } catch (error) {
              Alert.alert('Delete failed', String(error))
            }
          })()
        },
      },
    ])
  }

  const requestAi = async (intent: string) => {
    setAiBusyIntent(intent)
    try {
      const response = await requestQuestAiProposals({ intent, questId })
      setAiSummary(response.summary)
      setAiActions(response.actions)
    } catch (error) {
      Alert.alert('AI unavailable', String(error))
    } finally {
      setAiBusyIntent(null)
    }
  }

  const acceptAiAction = async (action: QuestAiProposalAction) => {
    try {
      await acceptQuestAiProposal(action)
      setAiActions((actions) => actions.filter((candidate) => candidate !== action))
    } catch (error) {
      Alert.alert('Proposal failed', String(error))
    }
  }

  if (!quest) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#6f7cf7" />
      </View>
    )
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.topActions}>
        <TouchableOpacity style={[styles.topAction, quest.status === 'done' && styles.topActionActive]} onPress={() => void handleComplete()}>
          <Text style={[styles.topActionText, quest.status === 'done' && styles.topActionTextActive]}>
            {quest.status === 'done' ? 'Completed' : 'Complete'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.topAction, quest.is_starred && styles.topActionActive]} onPress={() => void handleStar()}>
          <Text style={[styles.topActionText, quest.is_starred && styles.topActionTextActive]}>
            {quest.is_starred ? 'Starred' : 'Star'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.topAction, isMyDay && styles.topActionActive]} onPress={() => void handleMyDay()}>
          <Text style={[styles.topActionText, isMyDay && styles.topActionTextActive]}>
            {isMyDay ? 'My Day' : 'Add My Day'}
          </Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.label}>Title</Text>
      <TextInput
        style={styles.titleInput}
        value={draftTitle}
        onChangeText={setDraftTitle}
        placeholder="Quest title"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Notes</Text>
      <TextInput
        style={[styles.input, styles.notesInput]}
        value={draftDescription}
        onChangeText={setDraftDescription}
        placeholder="Add details..."
        placeholderTextColor="#8b8f96"
        multiline
      />

      <Text style={styles.label}>Status</Text>
      <View style={styles.wrapRow}>
        {STATUSES.map((status) => (
          <TouchableOpacity
            key={status}
            style={[styles.chip, quest.status === status && styles.chipActive]}
            onPress={() => void handleStatusChange(status)}
          >
            <Text style={[styles.chipText, quest.status === status && styles.chipTextActive]}>{humanize(status)}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.label}>Priority</Text>
      <View style={styles.wrapRow}>
        {PRIORITIES.map((priority) => (
          <TouchableOpacity
            key={priority}
            style={[styles.chip, draftPriority === priority && styles.chipActive]}
            onPress={() => setDraftPriority(priority)}
          >
            <Text style={[styles.chipText, draftPriority === priority && styles.chipTextActive]}>{priority}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.label}>Category</Text>
      <TextInput
        style={styles.input}
        value={draftCategory}
        onChangeText={setDraftCategory}
        placeholder="Main Quest, Side Quest, Routine..."
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Icon</Text>
      <TextInput
        style={styles.input}
        value={draftIcon}
        onChangeText={setDraftIcon}
        placeholder="Q"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Energy</Text>
      <View style={styles.wrapRow}>
        <TouchableOpacity
          style={[styles.chip, draftEnergy === null && styles.chipActive]}
          onPress={() => setDraftEnergy(null)}
        >
          <Text style={[styles.chipText, draftEnergy === null && styles.chipTextActive]}>none</Text>
        </TouchableOpacity>
        {ENERGY_LEVELS.map((energy) => (
          <TouchableOpacity
            key={energy}
            style={[styles.chip, draftEnergy === energy && styles.chipActive]}
            onPress={() => setDraftEnergy(energy)}
          >
            <Text style={[styles.chipText, draftEnergy === energy && styles.chipTextActive]}>{energy}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.label}>Estimate Minutes</Text>
      <TextInput
        style={styles.input}
        value={draftEstimate}
        onChangeText={setDraftEstimate}
        placeholder="30"
        placeholderTextColor="#8b8f96"
        keyboardType="number-pad"
      />

      <Text style={styles.label}>Start Date</Text>
      <TextInput
        style={styles.input}
        value={draftStartDate}
        onChangeText={setDraftStartDate}
        placeholder="YYYY-MM-DD or ISO date"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Due Date</Text>
      <TextInput
        style={styles.input}
        value={draftDueDate}
        onChangeText={setDraftDueDate}
        placeholder="YYYY-MM-DD or ISO date"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Repeat</Text>
      <View style={styles.wrapRow}>
        {RECURRENCE_OPTIONS.map((option) => (
          <TouchableOpacity
            key={option.label}
            style={[styles.chip, draftRrule === option.value && styles.chipActive]}
            onPress={() => setDraftRrule(option.value)}
          >
            <Text style={[styles.chipText, draftRrule === option.value && styles.chipTextActive]}>{option.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity style={[styles.saveButton, isSaving && styles.buttonDisabled]} onPress={() => void handleSave()} disabled={isSaving}>
        <Text style={styles.saveButtonText}>{isSaving ? 'Saving...' : 'Save Changes'}</Text>
      </TouchableOpacity>

      <Text style={styles.label}>AI Suggestions</Text>
      <View style={styles.wrapRow}>
        <TouchableOpacity style={styles.chip} onPress={() => void requestAi('break_into_subtasks')} disabled={aiBusyIntent !== null}>
          <Text style={styles.chipText}>{aiBusyIntent === 'break_into_subtasks' ? 'Working...' : 'Break into steps'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.chip} onPress={() => void requestAi('suggest_schedule')} disabled={aiBusyIntent !== null}>
          <Text style={styles.chipText}>{aiBusyIntent === 'suggest_schedule' ? 'Working...' : 'Suggest schedule'}</Text>
        </TouchableOpacity>
      </View>
      {aiSummary ? <Text style={styles.aiSummary}>{aiSummary}</Text> : null}
      {aiActions.map((action) => (
        <View key={`${action.type}-${action.label}-${action.confidence}`} style={styles.aiCard}>
          <Text style={styles.aiTitle}>{action.label}</Text>
          <Text style={styles.aiReason}>{action.rationale}</Text>
          <View style={styles.actionRow}>
            <TouchableOpacity style={styles.smallActionActive} onPress={() => void acceptAiAction(action)}>
              <Text style={styles.smallActionTextActive}>Accept</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.smallAction} onPress={() => setAiActions((actions) => actions.filter((candidate) => candidate !== action))}>
              <Text style={styles.smallActionText}>Dismiss</Text>
            </TouchableOpacity>
          </View>
        </View>
      ))}

      <Text style={styles.label}>Subtasks ({subtasks.length})</Text>
      {subtasks.map((subtask) => (
        <View key={subtask.id} style={styles.subtaskRow}>
          <TouchableOpacity onPress={() => void toggleSubtask(subtask.id, !subtask.is_completed)}>
            <Text style={styles.checkbox}>{subtask.is_completed ? '[x]' : '[ ]'}</Text>
          </TouchableOpacity>
          <Text style={[styles.subtaskTitle, subtask.is_completed && styles.subtaskDone]}>{subtask.title}</Text>
          <TouchableOpacity onPress={() => handleDeleteSubtask(subtask.id, subtask.title)}>
            <Text style={styles.deleteBtn}>Delete</Text>
          </TouchableOpacity>
        </View>
      ))}

      <View style={styles.addSubtaskRow}>
        <TextInput
          style={styles.input}
          placeholder="Add subtask..."
          placeholderTextColor="#8b8f96"
          value={newSubtask}
          onChangeText={setNewSubtask}
          onSubmitEditing={() => void handleAddSubtask()}
        />
        <TouchableOpacity style={styles.addSubtaskBtn} onPress={() => void handleAddSubtask()}>
          <Text style={styles.addSubtaskText}>Add</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity style={styles.deleteQuestButton} onPress={handleDelete}>
        <Text style={styles.deleteQuestText}>Delete Quest</Text>
      </TouchableOpacity>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d0f12' },
  content: { padding: 20, paddingBottom: 60 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0d0f12' },
  topActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 18 },
  topAction: { borderWidth: 1, borderColor: '#2a2d36', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: '#1a1c23' },
  topActionActive: { backgroundColor: '#252a58', borderColor: '#6f7cf7' },
  topActionText: { color: '#8b8f96', fontSize: 13, fontWeight: '700' },
  topActionTextActive: { color: '#e8eaed' },
  titleInput: { backgroundColor: '#1a1c23', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, color: '#e8eaed', fontSize: 22, fontWeight: '700', borderWidth: 1, borderColor: '#2a2d36' },
  input: { backgroundColor: '#1a1c23', borderRadius: 6, paddingHorizontal: 12, paddingVertical: 10, color: '#e8eaed', fontSize: 15, borderWidth: 1, borderColor: '#2a2d36' },
  notesInput: { minHeight: 96, textAlignVertical: 'top', lineHeight: 22 },
  label: { fontSize: 13, fontWeight: '600', color: '#8b8f96', textTransform: 'uppercase', marginTop: 20, marginBottom: 8 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 6, backgroundColor: '#1a1c23', borderWidth: 1, borderColor: '#2a2d36' },
  chipActive: { backgroundColor: '#6f7cf7', borderColor: '#6f7cf7' },
  chipText: { fontSize: 13, color: '#8b8f96', textTransform: 'capitalize' },
  chipTextActive: { color: '#fff', fontWeight: '600' },
  saveButton: { backgroundColor: '#6f7cf7', borderRadius: 8, alignItems: 'center', paddingVertical: 12, marginTop: 22 },
  buttonDisabled: { opacity: 0.6 },
  saveButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  aiSummary: { color: '#8b8f96', fontSize: 13, lineHeight: 19, marginTop: 8 },
  aiCard: { backgroundColor: '#1a1c23', borderRadius: 8, padding: 12, marginTop: 8, borderWidth: 1, borderColor: '#2a2d36' },
  aiTitle: { color: '#e8eaed', fontSize: 14, fontWeight: '700' },
  aiReason: { color: '#8b8f96', fontSize: 12, lineHeight: 18, marginTop: 4 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  smallAction: { borderWidth: 1, borderColor: '#2a2d36', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  smallActionActive: { borderWidth: 1, borderColor: '#6f7cf7', borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#252a58' },
  smallActionText: { color: '#8b8f96', fontSize: 12, fontWeight: '700' },
  smallActionTextActive: { color: '#e8eaed', fontSize: 12, fontWeight: '700' },
  subtaskRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, gap: 10, borderBottomWidth: 1, borderBottomColor: '#1e2028' },
  checkbox: { fontSize: 15, color: '#6f7cf7', fontWeight: '700' },
  subtaskTitle: { flex: 1, fontSize: 15, color: '#e8eaed' },
  subtaskDone: { textDecorationLine: 'line-through', color: '#8b8f96' },
  deleteBtn: { color: '#ff6666', fontSize: 13, fontWeight: '700' },
  addSubtaskRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  addSubtaskBtn: { backgroundColor: '#2a2d36', borderRadius: 6, paddingHorizontal: 14, justifyContent: 'center' },
  addSubtaskText: { color: '#e8eaed', fontSize: 13, fontWeight: '700' },
  deleteQuestButton: { borderWidth: 1, borderColor: '#693030', borderRadius: 8, alignItems: 'center', paddingVertical: 12, marginTop: 28 },
  deleteQuestText: { color: '#ff6666', fontSize: 15, fontWeight: '700' },
})

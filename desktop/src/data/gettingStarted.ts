export interface GettingStartedStep {
  id: string
  title: string
  description: string
  icon: string
  action?: {
    label: string
    view: 'hub' | 'pages' | 'quests' | 'calendar' | 'inbox' | 'settings' | 'vault-browser' | 'knowledge-graph' | 'trash'
  }
}

export const GETTING_STARTED_STEPS: GettingStartedStep[] = [
  {
    id: 'vaults',
    title: 'Start with a vault',
    description: 'Vaults separate your workspace into **cloud-synced** or **local-only** spaces. Use the vault selector in the sidebar before creating pages, cards, quests, or calendar data.',
    icon: 'V',
    action: { label: 'Open vaults', view: 'vault-browser' },
  },
  {
    id: 'pages',
    title: 'Build structured pages',
    description: 'Pages are the main writing surface. Create a page, add rich blocks, use slash commands for structure, and keep related material close to the page.',
    icon: 'P',
    action: { label: 'Open pages', view: 'pages' },
  },
  {
    id: 'canvas',
    title: 'Map spatial ideas on canvas',
    description: 'Canvas supports freeform thinking with nodes, drawing, shapes, and sections. Use it when the relationship between ideas matters as much as the text itself.',
    icon: 'C',
    action: { label: 'Open workspace', view: 'vault-browser' },
  },
  {
    id: 'quests',
    title: 'Turn work into quests',
    description: 'Quests track tasks, subtasks, priority, My Day planning, recurring work, and lightweight progress. Habits add streaks for repeated routines.',
    icon: 'Q',
    action: { label: 'Open quests', view: 'quests' },
  },
  {
    id: 'calendar',
    title: 'Plan time in Chrono',
    description: 'Calendar views organize events by day, week, and month. Time blocks and Sectograph help you see the shape of the current day.',
    icon: 'T',
    action: { label: 'Open calendar', view: 'calendar' },
  },
  {
    id: 'capture',
    title: 'Capture quickly',
    description: 'Use `Ctrl+Shift+K` for quick capture. Send quick notes, checklists, and reminders into Inbox for later triage.',
    icon: 'I',
    action: { label: 'Open inbox', view: 'inbox' },
  },
  {
    id: 'synix',
    title: 'Work with Synix intentionally',
    description: 'Synix can answer questions and propose actions using approved module contracts. Review tool cards and citations before accepting changes.',
    icon: 'A',
    action: { label: 'Open hub', view: 'hub' },
  },
  {
    id: 'privacy',
    title: 'Protect private data',
    description: 'Local vaults are air-gapped from cloud AI and sync. Use app lock, exports, and privacy settings to control recovery and data boundaries.',
    icon: 'S',
    action: { label: 'Open settings', view: 'settings' },
  },
]

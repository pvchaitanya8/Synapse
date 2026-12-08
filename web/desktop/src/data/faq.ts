export type FaqCategory = 'General' | 'Sync' | 'AI' | 'Privacy' | 'Mobile'

export interface FaqEntry {
  id: string
  question: string
  answer: string
  category: FaqCategory
}

export const FAQ_CATEGORIES: FaqCategory[] = ['General', 'Sync', 'AI', 'Privacy', 'Mobile']

export const FAQ_ENTRIES: FaqEntry[] = [
  {
    id: 'cloud-vs-local-vault',
    question: 'What is the difference between a cloud vault and a local vault?',
    answer: 'Cloud vaults can sync across your devices. Local vaults stay on this device and are air-gapped from cloud sync and cloud AI features.',
    category: 'General',
  },
  {
    id: 'first-vault',
    question: 'What should I create first?',
    answer: 'Create a vault first, then add folders, pages, Q Cards, quests, or calendar items inside it. The vault is the privacy and organization boundary.',
    category: 'General',
  },
  {
    id: 'pages-vs-q-cards',
    question: 'When should I use a page instead of a Q Card?',
    answer: 'Use pages for structured writing and long-term knowledge. Use Q Cards for fast capture, reminders, checklists, and lightweight notes.',
    category: 'General',
  },
  {
    id: 'keyboard-shortcuts',
    question: 'What keyboard shortcuts are available?',
    answer: 'Open the Keyboard Shortcuts tab in this help screen. The in-app Ctrl+/ shortcut also opens the compact shortcuts reference.',
    category: 'General',
  },
  {
    id: 'offline-desktop',
    question: 'Can I use Synapse offline?',
    answer: 'The desktop app is designed for local-first work. Cloud vault changes queue locally and sync when connectivity returns; mobile is a thinner companion client.',
    category: 'Sync',
  },
  {
    id: 'sync-order',
    question: 'How does sync decide which change wins?',
    answer: 'Synapse uses hybrid logical clocks for conflict ordering. Local writes enter an outbox, push first, then pull newer remote changes.',
    category: 'Sync',
  },
  {
    id: 'sync-not-running',
    question: 'Why are changes not appearing on another device?',
    answer: 'Check that you are in a cloud vault, signed in with the same account, online, and that the backend service is reachable from both devices.',
    category: 'Sync',
  },
  {
    id: 'clock-drift',
    question: 'Why did sync reject a change because of clock drift?',
    answer: 'The backend rejects pushes when a device clock is more than five minutes out of sync. Correct the system clock and retry.',
    category: 'Sync',
  },
  {
    id: 'synix-disabled-local',
    question: 'Why is Synix disabled for my local vault?',
    answer: 'Local vaults are air-gapped. Synix cloud or network-backed actions are disabled there to preserve the privacy boundary.',
    category: 'AI',
  },
  {
    id: 'ai-model-not-responding',
    question: 'Why is the AI model not responding?',
    answer: 'Confirm the configured model provider is reachable, required API keys are present, and local model assets are installed if you are using local inference.',
    category: 'AI',
  },
  {
    id: 'ai-setup',
    question: 'How do I set up the AI model?',
    answer: 'Open Settings and review the AI section. Use mock mode for development when you do not want live LLM calls.',
    category: 'AI',
  },
  {
    id: 'ai-writes',
    question: 'Can Synix change my workspace without review?',
    answer: 'No. Synix must use approved tool contracts and review flows. It should not write hidden state or bypass module APIs.',
    category: 'AI',
  },
  {
    id: 'encryption',
    question: 'Is my data encrypted?',
    answer: 'Local vault data is protected by the app lock and local encryption flow. Cloud data relies on backend, database, transport, and account protections.',
    category: 'Privacy',
  },
  {
    id: 'export-data',
    question: 'How do I export my data?',
    answer: 'Use Settings for account and data controls. Export support is part of the privacy and recovery workflow.',
    category: 'Privacy',
  },
  {
    id: 'delete-account',
    question: 'What happens when I delete my account?',
    answer: 'Account deletion is expected to remove PostgreSQL data, object storage, Redis user keys, and request LangSmith trace deletion where applicable.',
    category: 'Privacy',
  },
  {
    id: 'mobile-connect',
    question: 'How do I connect Synapse on mobile?',
    answer: 'Install the mobile app, sign in with the same account, and use cloud vaults for data you want visible on both desktop and mobile.',
    category: 'Mobile',
  },
  {
    id: 'mobile-offline',
    question: 'Does mobile work offline?',
    answer: 'Mobile keeps lightweight cached state for companion use, but V1 mobile does not have the same full offline local database as desktop.',
    category: 'Mobile',
  },
]

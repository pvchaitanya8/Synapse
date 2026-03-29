Copyright (c) 2025 Pennada Venkata Chaitanya
This software is licensed under the PolyForm Noncommercial License 1.0.0.
You may not use this file for commercial purposes. 
See the LICENSE file in the project root for full terms.

# Project: Synapse
> From Scattered Notes to Connected Mind

Synapse is the intelligent workspace and sidekick designed to support you through every stage of your research thesis. It brings structure and clarity to your project, transforming a complex body of information into a cohesive and connected final work, with intelligence fabrics woven throughout the space.

Don't just write a thesis - chart the frontiers of the unknown.

# Features:

## Feature: Quests
This scope defines the "Quests" module, which functions as the central, intelligent task management system for the entire Synapse ecosystem. This module is **cloud-synced** across all devices.

### 1. Core Principle: Tasks Live With Knowledge
The foundational concept of Quests is that tasks are not just separate items in a list. They are actionable items that live within the fabric of your notes and canvases.

### 2. Task Creation (Input Methods)
Users can create tasks in two primary ways:
* **Direct Entry:** A user can create a task directly inside the Quests module.
* **Contextual Capture (Smart Trigger - Cloud Vaults Only):**
    * While in any `Page` or `canvas` within a **Cloud Vault**, the user can type a trigger like `/[]: do research on this`.
    * This action automatically captures the task and prompts the user for details (deadline, collection).
    * Upon confirmation, the task is added to the central Quests list and synced. 
    * *Crucially, this smart trigger is disabled inside Local Vaults to guarantee data privacy and prevent local data from leaking into the cloud-synced Quests database.*

### 3. Anatomy of a Quest (Task Properties)
Each individual task will support the following fields:
* **Title**
* **Sub-tasks**
* **Deadline** (Due Date)
* **Reminder notifications**
* **Repeat option** (Recurring schedule)
* **Ability to switch to the current iteration** (for recurring tasks)
* **Priority dropdown**
* **File attachments** (Up to 10 MB)
* **Notes** (Markdown-enabled)
* **Link to Origin** (The link to the source note/canvas, if created via Smart Trigger)

### 4. Task Organization (Collections & Views)
The Quests module will be organized into two main categories:

**A. User-Created Collections (Custom Lists)**
* These are flexible lists you create for specific projects or areas (e.g., "Thesis Draft," "Home Reno").
* Each collection can have a **logo and a title**.

**B. Smart Lists (Default Views/Tabs)**
These are the main app views for managing your tasks:
* **My Day:** The focus list for today. It will show tasks due today and tasks you manually add to it.
* **Priority view:** A view of all tasks marked with high priority.
* **Default Collection (Inbox):** This list holds all tasks that have been collected (e.g., via Smart Trigger) but are **not yet mapped to a specific collection**. This serves as the triaging area.
* **Habits Tracker:** A dedicated module for defining habits and tracking streaks.

### 5. AI-Powered Enhancements
The Quests module will be enhanced with intelligence:
* **Natural Language Processing (NLP) Capture:** Use a "Quick Add" feature to type `Submit Q3 report by 5pm tomorrow !important`, and have the AI parse and set all properties automatically.
* **Proactive Planning:** The "My Day" view will feature the AI Assistant suggesting which tasks to add to your day based on deadlines and your recent activity.
* **Action Item Extraction:** An optional AI function to scan a notes page and present a list of suggested tasks to be created.
* **Cheering Section:** Displays short, gamified micro-messages (e.g., “XP +10”, “Streak secured”) when a habit is completed. Powered by lightweight heuristic logic for fast, offline, and privacy-safe feedback. Falls back to simple random selection if unavailable.

### 6. Platform Availability
* **Desktop App:** **Full Access**
* **Mobile App:** **Full Access**
* **Synix (AI Agent):** **AI Access** (The AI can create, update, and manage tasks via voice command).

---

## Feature: Calendar View
This scope defines the `Calendar View` module, which functions as the foundational layer for your time management hub. This module is **cloud-synced** across all devices.

### 1. Core Principle: A Unified Command Center
The foundation of this feature is a **proprietary, cloud-synced event database**. It is a native calendar system built directly into Synapse, storing all events in an internal database without reliance on external APIs or third-party calendar services.

### 2. Core Functionality (CRUD)
* **Full Event Management:** Users can **create, edit, and manage** all calendar events directly within the Synapse app.
* **Real-Time Cloud Sync:** Changes made in Synapse are **instantly synchronized** across all devices, with all data stored securely in the internal event database.

### 3. Event Creation Methods
1.  **Direct Creation:** Users can create events using a standard UI (e.g., clicking a time slot, using a "New Event" button).
2.  **AI-Powered Natural Language Creation:** Users can quickly create events by typing commands into the `Synapse AI Agent`.

### 4. Interface & Views
* **Multiple Views:** Users can switch between familiar calendar layouts to see both immediate details and the bigger picture.
    * **Day View**
    * **Week View**
    * **Month View**

### 5. Notifications
* **Customizable Reminders:** Users can set and receive intelligent, customizable notifications for upcoming events to stay on track.

### 6. Integrations with other Synapse Modules
* **Quests Integration:** Ability to *optionally* display tasks from your `Quests` module that have a specific deadline directly on the calendar for a unified view of your schedule.
* **Data Bank Integration (Cloud Vaults Only):** Ability to link calendar events to specific `Pages` or `Canvases` in your Cloud Vaults for context (e.g., link the "Thesis Defense" event to your "Final Draft" page).
* **AI Agent Integration:** The `Synapse AI Agent` can "Control Your Chrono View". Users can ask, "What does my schedule look like tomorrow afternoon?" or "Move my 2pm meeting to 3pm."
* **Proactive Task Scheduling:** This connects Quests to your Calendar View. The AI will see high-priority tasks in your Quests list and proactively suggest booking time in your Calendar to complete them. Example: "Your Quest 'Submit first draft' is due in 3 days. Your calendar is 70% free tomorrow. Would you like me to book a 2-hour 'Deep Work' block to work on it?"

### 7. Platform Availability
* **Desktop App:** **Full Access** (View, create, edit, and manage events).
* **Mobile App:** **Full Access** (View, create, edit, and manage events).
* **Synapse AI Agent:** **AI Access** (The AI can read, create, and modify calendar events via voice/text command).

---

## Feature: Sectograph
Scope Definition: Sectograph (Part of Chrono View). This scope defines the `Sectograph` module, which is the primary visual planner for your `Chrono View`. It transforms your schedule into an intuitive, at-a-glance clock face, helping you _see_ your time and how you allocate your focus.

### 1. Core Principle: Visualizing Your Day
The Sectograph is a 12 or 24-hour visual planner that displays your day as a clock face or pie chart. It is not a separate calendar; it is a _visual projection_ of the events from your `Calendar View` and other Synapse modules onto this clock interface.

### 2. Core Functionality
- **Event Visualization:** All events from your `Calendar View` are automatically displayed as colored arcs or sectors on the clock dial.
- **At-a-Glance Tracking:** The view clearly shows the start and end times of events, the duration of each event, and the idle time in between. It helps you intuitively understand what's next and how much time is left in your current task.
- **Custom Views:** The user can toggle between a 12-hour and a 24-hour display.

### 3. Event Creation (Time Blocking)
In addition to _displaying_ calendar events, the Sectograph is your primary tool for **personal time blocking**.
- **Direct Creation:** Users can create personal time blocks directly in the Sectograph for activities like "Deep Work," "Reading," or "Exercise".
- **No Calendar Clutter:** These personal blocks are saved _within Synapse_ and displayed on the Sectograph, but they will **not** be synced back to Google Calendar. This allows you to plan your focus time without cluttering your formal calendar.

### 4. Integrations with other Synapse Modules
- **Calendar View:** This is the _source_ for all calendar events. The Sectograph reads directly from the `Calendar View`.
- **Quests Integration:** The AI will proactively suggest time blocks based on your `Quests`.
  - **Example:** "Your `Quest` 'Submit first draft' is due in 3 days. Your Sectograph shows 4 hours of free time tomorrow morning. **Would you like to block 2 hours for 'Deep Work'?"**

### 5. Platform Availability
- **Desktop App:** **Full Access** (View and create Sectograph time blocks).
- **Mobile App:** **Read Access** (View "Chrono Views").

---

## Feature: Quick Capture
This scope defines the `Quick Capture` module, which is your single, unified inbox for capturing all internal ideas and external content. This module is **cloud-synced** across all devices.

### 1. Core Principle: A Unified Inbox
The goal is to provide a single, frictionless "inbox" for all captured information, whether it's a fleeting thought or a 10-page article. It works offline-first, saving everything locally and syncing when reconnected.

### 2. Capture Methods & Content Types
**A. Internal Content (Creating)**
* **Trigger:** Global shortcut on desktop, or the app on mobile.
* **Inputs:**
    * Text notes
    * Checklists
    * Voice memos (with auto-transcription)
    * Free-form sketches
    * Photos & File attachments
* **AI Feature:** **Image-to-Text (OCR)** for extracting text from captured images.
* **AI Feature:** **"Smart Memo" Processing** to auto-create tasks, calendar events, or notes from a single voice memo.
* *Processing Note:* To ensure privacy, OCR and Voice Transcription utilize local, on-device models. Short memos and single images process instantly. For massive payloads (e.g., a 1-hour recorded lecture), the system instantly queues the task in the background, displaying a "Processing locally..." indicator so the user's UI never freezes.

**B. External Content (Clipping)**
* **Trigger:** Pasting a URL directly into the Desktop App, or using the native "Share" menu on the Mobile App.
* **Inputs:**
    * Web pages
    * Articles
    * Videos
    * Text snippets
* **Core Feature:** Synapse will automatically strip away ads and clutter, providing a **clean, focused reading experience**.
* **AI Feature (Text-to-Speech):** The ability to listen to this saved text content with natural-sounding text-to-speech.

### 3. Smart Organization
All items, regardless of type, will land in the `Quick Capture` inbox and can be organized using:
* **Tags** (e.g., `RIT`, `To-Read`, `Thesis-Idea`, `Todo`)
* **Categories**
* **Color-coding**

### 4. Platform Availability
* **Desktop App:** **Full Access**
* **Mobile App:** **Full Access**

---

## Feature: Vaults
Vaults (The Data Bank). This scope defines the `Vaults`, which are the core containers for your unified knowledge base. This is the central "brain" of Synapse, designed to capture, organize, and connect all your work.

### 1. Core Principle: The Absolute Privacy Boundary
Vaults are the primary containers for your work. To solve the complex intersection of AI and absolute privacy, Synapse strictly enforces a functional boundary between its two Vault types:
* **Cloud Vaults (The Connected Mind):** End-to-end synced folders. These are fully integrated with the Synix AI Agent, Quests, Calendar, and Quick Capture. Data is encrypted in transit and at rest in the cloud database.
* **Local Vaults (The Air-Gapped Safe):** 100% offline, encrypted exclusively on the device's hard drive. To guarantee complete privacy, **all cloud-enabled features are strictly disabled inside a Local Vault.** This means no Synix AI access, no `/[]` Quest triggers, no Calendar linking, and no Cloud sync. When a user opens a Local Vault, they are explicitly informed that they are in a completely private, offline editing environment.

### 2. Content Types (Entities)
Inside a Vault, users can create two main types of content:
1.  **Pages:** Notion-style dynamic pages. These are perfect for organized notes, project plans, and personal wikis, supporting rich text, databases, and nested content.
2.  **Canvases:** FigJam-style infinite canvases. These are ideal for mind-mapping, flowcharts, sketching, and visual brainstorming.

### 3. Organization & Structure
Users can organize their Pages and Canvases in three ways:
1.  **Folders:** Grouping related items into a traditional hierarchical structure.
2.  **Tags:** Adding tags to any Page or Canvas for easy categorization and retrieval.
3.  **Knowledge Graph:** An Obsidian-like visual graph that shows the connections *between* your Pages and Canvases.

### 4. Key Features of Vaults
* **Knowledge Graph Features:**
    * **Visual Node Intelligence:** Nodes on the graph can change size based on connections or word count and have automatic icons/colors.
    * **Meaningful Connections:** The ability to define the *type* of link between notes (e.g., "supports," "refutes," "is an example of").
    * **Temporal Analysis (Time Machine):** A timeline slider to see how your knowledge graph has evolved over time.
    * **Advanced Filtering & Pathfinding:** A query bar to filter the graph (e.g., show only notes with a 'Thesis' tag) and find the shortest path between two ideas.

* **Core System Features:**
    * **Version History:** A Git-like history for every Page and Canvas. To prevent database bloat, version history utilizes a delta-diff storage strategy (e.g., `diff-match-patch`). 
        * *Local Vaults:* History is stored in a `page_versions` shadow table within the local SQLite database.
        * *Cloud Vaults:* Auto-snapshots are stored as delta diffs in PostgreSQL with a strict 90-day retention policy, while user-created "Named Milestones" store the full content and are kept indefinitely.
    * **Security & Privacy (Enforced Boundaries):**
        * *Cloud Vaults:* Protected via industry-standard Encryption in Transit (TLS) and Server-Side Encryption at Rest (AES-256). The cloud AI Agent requires plaintext access in memory to perform RAG.
        * *Local Vaults:* Protected by true End-to-End Encryption (E2EE) / Zero-Access Encryption. The data never leaves the device and uses local SQLCipher keys derived from the user's PIN. 
    * **Offline First:** Full offline access is built-in. All changes are saved locally and synced seamlessly when you're back online.

### 5. AI & Module Integrations
**CRITICAL RULE: All integrations listed below (Synix AI, Quests, Calendar) apply EXCLUSIVELY to Cloud Vaults. Local Vaults do not participate in these integrations.**

This section defines how the `Vaults` module interoperates with the `Synapse AI Agent` and other modules to create an intelligent, automated workspace.

#### A. Synapse AI Agent Integration (Cloud Vaults Only)
This defines the AI's core abilities when interacting with `Vault` content.

* **Deterministic Conversational RAG:** The AI can read, summarize, and analyze all content within your Vaults to answer your questions. **To maintain academic rigor, the AI is strictly prompted to prioritize deterministic retrieval (extracting direct quotes and facts) over generative summarization.**
* **Trust Through Citation (Mandatory):** Every AI answer MUST be accompanied by footnotes with clickable links back to the source `Pages` or `Canvases`. Uncited claims are treated as hallucinations and flagged.
* **Writer's Assistant:** The AI can rephrase text, check clarity, and make corrections on any `Page`.
* **Fact Check:** An AI tool to verify the accuracy of highlighted text against your notes or the web.

#### B. Vault-Native AI (Automated Organization)
These are proactive AI features that work in the background to manage your `Vaults` automatically. **Crucially, to protect the user's focus state, these suggestions appear as subtle, dismissible UI hints (e.g., a muted icon or a small side-panel), never as intrusive popups.**
* **Smart-Filing & Tagging:** When you create a new `Page` (especially from `Quick Capture`), the AI will read the content and proactively suggest a `Folder` and relevant `Tags` via a passive one-click approval button.
* **Proactive Connection Surfacing (Hybrid Embedding Strategy):** As you write a `Page`, a "Related Notes" side-panel populates with semantically similar notes. To ensure instant, zero-latency updates without blocking the UI, this uses a hybrid architecture:
    * *For Local Vaults:* A bundled local CPU embedding model (`all-MiniLM-L6-v2`) instantly generates the query and searches the local `ChromaDB` index.
    * *For Cloud Vaults:* The same local CPU model generates the query vector (saving network overhead), which is then sent to the cloud `pgvector` database via a heavily debounced search query (~800ms pause in typing) to fetch cloud-wide relations.
* **AI-Suggested Milestones:** The AI will automatically detect significant changes to a `Page` or `Canvas` and passively display a "Save as Milestone?" hint.

#### C. Quests Integration
This connects your knowledge directly to your actions.

* **Manual Task Creation:** Tasks created with the `/[]` trigger inside a `Page` will permanently link back to that `Page`, providing full context.
* **Proactive Action Item Detection:** After you finish editing a `Page` (especially one tagged "Meeting Notes"), the AI will scan the text. If actionable items are found, a subtle "Tasks Detected" indicator will appear, allowing the user to review and approve them into `Quests` with a single click.

#### D. Calendar Integration
This connects your knowledge directly to your time.
* **Manual Linking:** Calendar events can be manually linked to a `Page` or `Canvas` for context (e.g., linking "Team Meeting" to "Project X Plan").
* **Automatic Context Linking:** When you create a `Calendar` event, the AI will scan your `Vaults` for relevant notes and proactively suggest linking them.
    * **Example:** You create an event titled "Meeting with Dr. Smith." The AI will pop up: "Should I link this event to your `Page` 'Notes on Thesis Feedback'?"

### 6. Platform Availability
* **Desktop App:** **Full CRUD** (Create, Read, Update, Delete) for both Cloud Vaults and Local Vaults. The desktop is the only platform capable of creating or accessing Local Vaults.
* **Mobile App:** **Full Access** for Cloud Vaults only. The mobile app has zero access to Local Vaults by design.
* **AI Agent:** The AI has read/write access EXCLUSIVELY to Cloud Vaults. Local Vaults are completely air-gapped from the AI Agent.

---

## Feature: Widget

### 1. Core Principle: Quick-Access Utilities
The `Widget Button` is a single button on the main dashboard that, when clicked, opens a pop-up or fly-out panel containing small, modular "widgets".

### 2. Core Functionality
The `Widget Button` panel will house the following tools:

* **Timer (Pomodoro):**
    * **Function:** A built-in focus timer to help users manage work and break intervals, based on the Pomodoro Technique.
    * **View:** Shows a customizable timer (e.g., 25:00) with controls for starting, stopping, pausing, and resetting.
    * **Settings:** Allows the user to set the duration for work ("focus") and break intervals.
    * **Integration (Potential):** Could integrate with `Quests` to allow a user to "Start a pomodoro session for this task."

### 3. Future Expansion
The modular design of this feature allows for easily adding other small widgets in the future, such as a calculator, a quick sticky note, or a weather widget.

### 4. Platform Availability
* **Desktop App:** **Full Access**. The `Widget Button` is part of the main `DashBoard`.
* **Mobile App:** No Access (Mobile operating systems have their own native widget systems to keep on home screen).

---

## Feature: Notifications & Resonating Tones

This scope defines the unified `Notifications` and `Resonating Tones` module. It functions as the centralized, **cloud-synced** system for delivering timely, relevant updates paired with a signature audio identity designed to support the "connected mind" philosophy of the Synapse ecosystem.

### 1. Core Principle: Relevant Updates & Functional Priority
The notification and audio system is designed to deliver important updates without creating digital noise. It balances utility with user comfort by splitting sounds and alerts into two functional layers:
* **Notification Signatures (Primary):** Necessary, high-priority alerts for time-sensitive updates (e.g., reminders, `Quests`, `Synix` insights). These use universally selected tones but respect strict Do-Not-Disturb (DND) logic.
* **Dynamic UI Soundscapes (Secondary):** Optional, grouped audio feedback for micro-interactions (e.g., button clicks, navigation). These sounds are designed to be rhythmic to maintain the user's pace, utilizing a single, unified sound signature to ensure a cohesive, non-distracting experience.

### 2. Audio Profiles (Resonating Tones)
Users can select a primary profile within **Settings** to apply universally to their system notifications or the UI group:
* **Digital**
    * **About:** Generated through digitally synthesized piano sampling, emulating the keystroke-triggered sound of a digital piano instrument.
* **Melodic**
    * **About:** Produced by striking tuned metal tines, similar to instruments like a kalimba or glockenspiel, creating a soft, bell-like musical tone.
* **Stringed**
    * **About:** Created by plucking tensioned nylon strings, resembling the acoustic behavior of instruments such as a cello or harp.
* **Signal**
    * **About:** Emitted as a clean, single-frequency electronic pulse, similar to signals generated by sonar or broadcast tone generators. *(Note: This tone is permanently hard-coded to the `Synix AI Agent` to provide a distinct, recognizable AI signature).*
* **Resonance**
    * **About:** Formed through sustained vibrational resonance of metal bodies, like a singing bowl or gong, producing deep, lingering harmonic tones.

### 3. Hierarchical Priority Levels
Alerts are automatically categorized into four distinct levels to determine their delivery method, visual prominence, and sensory feedback:
* **Priority 1: Critical (Interrupt)**
    * **Triggers:** Critical calendar conflicts, security alerts (App Lock failures), or high-urgency `Synix` insights.
    * **Behavior:** Overrides Do-Not-Disturb (DND) settings. persists on-screen until explicitly acknowledged.
    * **Audio/Haptic:** **Signal** tone paired with a continuous, sharp haptic pulse.
* **Priority 2: Actionable (Standard)**
    * **Triggers:** Reminders for tasks in `Quests` with immediate deadlines or upcoming `Calendar View` events.
    * **Behavior:** Delivers via Push Notification on mobile and In-App toast on desktop. respects active DND states.
    * **Audio/Haptic:** User's universally selected **Resonating Tone** (e.g., Melodic, Stringed) with a standard haptic rhythm.
* **Priority 3: Contextual (Passive)**
    * **Triggers:** `Synix` suggestions for tagging, filing, or "Knowledge Graph" connection discoveries.
    * **Behavior:** Surfaces silently in the In-App Notification Center. Does not trigger immediate push alerts. batched into Scheduled Digests.
    * **Audio/Haptic:** Silent (or utilizes a subtle visual "breathing" indicator on the desktop tray).
* **Priority 4: Silent (Invisible)**
    * **Triggers:** Background updates, Cloud Sync completions, or automatic Version History snapshots.
    * **Behavior:** Logged silently in the system history without visual or audio alerts.

### 4. Synchronization & Delivery (Anti-Flood Logic)
Leveraging the backend synchronization architecture, the Notification Center seamlessly aggregates alerts across devices while preventing alert fatigue:
* **Automatic Read (Cross-Device Sync):** When a user opens the notification center or interacts with a notification on any device, it is automatically marked as “read” and synchronized across all platforms near-instantly.
* **Sync Relevancy & Anti-Flood:** If the Desktop App reconnects after being offline, notifications already marked as "read" on the mobile client are silently dismissed. Passive alerts older than 24 hours are routed to the history log without triggering new audio alerts.
* **Scheduled Digests:** `Synix` curates low-priority insights and sends a "Weekly Digest" via push notification to the mobile app, alongside a "Welcome Back" briefing in the desktop Notification Center when the user re-visits the app.

### 5. Interactive Quick Actions
To maintain a "Flow State," notifications are actionable directly from the OS level:
* **Direct Interaction:** Users can swipe or click notifications to "Snooze," "Mark as Done" (for `Quests`), or "Archive" an insight without fully opening the application.
* **Snooze to My Day:** Moves a task reminder directly into the user's focus list for today.
* **Synix Quick-Reply:** Allows direct contextual replies to proactive agent insights directly from the notification banner.

### 6. Dynamic UI Sound Logic (Adaptive Navigation)
To prevent audio fatigue during high-speed navigation across the workspace, the Dynamic UI Soundscapes group utilizes adaptive logic:
* **Unified Signature:** All UI interactions share one consistent sound signature to maintain a rhythmic flow.
* **Velocity Throttling:** If navigation speed exceeds a specific threshold (e.g., rapid switching between multiple `Pages` or `Canvases` within seconds), UI sounds are automatically dampened or silenced until navigation speed stabilizes.
* **Group Toggle:** Users can disable the entire UI Soundscape group with a single toggle in **Settings**, keeping essential Notification Signatures active.

### 7. Focus Management & Privacy
The system strictly adheres to the user's concentration requirements and data security:
* **Intelligent Do-Not-Disturb (DND):**
    * *Deep Work Integration:* Activating a "Pomodoro Timer" or "Deep Work" block via the `Widget` module automatically suppresses Priority 2 and 3 notifications and silences UI interaction sounds.
    * *Contextual Auto-DND:* `Synix` can detect high-intensity activity (e.g., rapid editing on an infinite canvas) and automatically suppress non-Critical notifications.
    * *Manual DND:* Configurable schedules in **Settings** where only Priority 1 alerts are permitted.
* **Notification Privacy (Content Redaction):**
    * Alerts originating from Private Pages (🔒) automatically redact sensitive content on lock screens, displaying generic text such as *"Update in Private Note"*.
    * If local App Lock is active, mobile push notifications require biometric/PIN authentication before revealing the payload.

### 8. Platform Availability
* **Desktop App:** **Full Access**.
* **Mobile App:** **Full Access**.

---

## Feature: Settings
This scope defines the `Settings` module, which is the centralized hub for configuring your account, managing data, customizing the application, ensuring accessibility, and controlling all integrations.

### 1. Core Principle: Full User Control & Transparency
The Settings module provides a single, organized location for the user to manage every aspect of their Synapse experience. It is built on the principle of absolute transparency, giving users granular control over their data, their privacy, and exactly how the application looks, sounds, and functions. 

### 2. Key Setting Categories
The Settings module will be organized into the following distinct sections:
* **Account & Security**
    * Manage your user profile and Google Authentication connection.
    * **App Lock Configuration:** Manage your Master PIN/Password and auto-lock timeout durations.
    * **Log Out:** Securely terminate the active session.
    * **Danger Zone (Delete Account):** A highly secure, PIN-protected flow to permanently delete your Synapse account. This triggers a strict "Right to be Forgotten" protocol, instantly wiping all cloud-synced database records and cloud-hosted file attachments. *(Note: The UI will explicitly warn users that encrypted `Local Vaults` must still be manually deleted from their physical hard drive).*
* **Appearance**
    * Toggle between Light, Dark, and System themes.
    * Option to change the application's primary accent color.
* **Accessibility**
    * **Visual:** Toggles for High-Contrast mode and dynamic text sizing for better readability.
    * **Motion:** A "Reduce Motion" toggle to disable UI animations (this will automatically inherit OS-level preferences by default).
    * **Navigation:** A global keyboard shortcut cheatsheet and explicit support for screen reader compatibility (ARIA optimizations).
    * **Audio Controls:** Dedicated volume sliders and toggles for `Resonating Tones` and dynamic UI soundscapes.
* **Notifications**
    * A dedicated panel for **Notification Preferences**.
    * Provides granular control to decide exactly which events (from `Quests`, `Calendar`, `Synix`, etc.) trigger an alert and how (in-app, push, or completely silent).
* **Data, Sync, Backup & Privacy**
    * **Sync Status:** Monitor and manage the real-time cloud synchronization status for `Quests`, `Calendar`, and `Quick Capture`.
    * **Local Vaults (Desktop Only):** Manage your local directory paths for your offline-only, encrypted data.
    * **Backup, Export & Recovery:** Options to export your entire workspace (cloud-synced and local data) into portable formats (e.g., Markdown bundles, JSON, CSV).
    * **Privacy Defaults:** Set your default security posture, such as forcing the "Exclude from AI" 🔒 toggle to be ON by default.
* **Open Cortex (AI Hub)**
    * Configure your active AI Engines (Local Inference, Cloud APIs, etc.).
    * Run the "Test My LLMs" diagnostic benchmark.

### 3. Platform Availability
* **Desktop App:** **Full Access**. 
* **Mobile App:** **Partial Access** (Omits desktop-only hardware and local vault configurations).

---
## Feature: Synix Agent
This scope defines **Synix**, the autonomous, conversational partner that functions as the central operating system for the entire Synapse ecosystem. It is designed to be the J.A.R.V.I.S. for your work, not only by executing commands but by proactively *traversing*, *digesting*, and *acting on* your knowledge.

It operates on a **Unified AI Interface**: All AI operations are orchestrated through a single framework. By default, intelligence is routed to the cloud. Users can override this to route processing to a local LLM endpoint (e.g., Ollama), but the interface remains unified and applies strictly to Cloud Vaults and actionable data.

### 1. Core Principle: The Autonomous Conversational OS
Synix is an **autonomous agent** with **agency**. It can understand complex, multi-step commands and execute them across all connected modules.

### 2. The Synix Interface
* **Dual Modality:** Switch between typing and a hands-free voice agent.
* **Proactive Notifications:** Synix pushes insights via the Notification center and the "My Day" view.

### 3. Core Capabilities (The "Jarvis" Layer)
This is how Synix "traverses" the app to "do what you say".
* **Multi-Step Agency:** Synix can understand and execute complex, chained commands that span multiple modules.
* **Data Bank (`Cloud Vaults`) Control:**
    * **Writer's Assistant & Fact Check:** Rephrase, correct, or verify any text on a `Page`.
    * **Conversational RAG:** Answer complex questions by reading, analyzing, and summarizing content from your synced Vaults.
    * **Connection Discovery:** Answer questions like, "What are the main conflicts between my note on 'Theory A' and my saved 'Paper B'?".
* **`Quests` (Tasks) Control:** Natural Language task generation and property mapping.
* **`Calendar` Control:** Natural Language event scheduling and management.

### 4. The Proactive Intelligence Layer (Event-Driven Actions)
In Version 1, Synix is strictly **event-driven** rather than continuously polling in the background. Synix only works when you give it data to process to preserve battery and compute.
* **"Smart Memo" Processing:** When you save a voice memo, Synix instantly parses the intent and creates tasks/notes.
* **Automated Organization:** When you save a new `Page`, Synix analyzes the content to suggest Folders and Tags.
* **Proactive Connection Surfacing:** As you type, Synix populates a "Related Notes" side-panel.

**Write Operation UI (Severity Indicators):**
* **Passive Writes:** Surfaces as a subtle, non-blocking toast notification (e.g., *"✨ Synix added 3 tags"*).
* **Active/Destructive Writes:** Surfaces as an active popup requiring explicit "Approve/Reject" user consent before the database is modified.

### 5. Core Technology Principles
* **Trust Through Citation:** Every answer Synix provides is accompanied by footnotes with clickable links to source notes.
* **Privacy & Control:** Synix respects all "Exclude from AI" 🔒 toggles.

### 6. Platform Availability
* **Desktop, Mobile Apps:** **Full Access**.
---

## Feature: Open Cortex (Modular AI Integrations)
Bring Your AI into the application & Open Integrations. This scope defines the `AI Engine Hub` and `Open Integrations` module. Rather than locking users into a single AI provider, Synapse transforms `Synix` into an autonomous agentic framework powered by the user's LLM of choice. It also turns Synapse into an interoperable platform by acting as a secure Model Context Protocol (MCP) Server for external applications.

### 1. Core Principle: The Extensible AI Framework
`Synix` provides the "brain structure"—the prompts, RAG pipelines, conversational memory, and database access tools—but the user selects the "engine" (the LLM) that processes the data. This guarantees ultimate flexibility, future-proofing, and absolute privacy control over your connected mind.

### 2. The AI Engine Hub (Connection Endpoints)
Within the `Settings` module, users can configure the active intelligence powering their workspace through four distinct connection pathways:
* **Direct Cloud APIs (Default):** Direct connection via user-provided API keys to frontier models (e.g., OpenAI, Anthropic, Gemini) for maximum reasoning capabilities without Synapse acting as a middleman.
* **Local Inference (Ollama / LM Studio):** A local host port connection (e.g., `http://localhost:11434`) ensuring zero data ever leaves the user's machine. 
    * **Architectural Note (Split Orchestration):** Because cloud servers cannot route to a user's local machine, choosing this option activates a lightweight `LangGraph-Lite` orchestrator bundled directly inside the Desktop app. It handles the workflow entirely on-device, only syncing the final output (e.g., a new Quest) back to the cloud.
    * **Capability Boundary:** `LangGraph-Lite` is strictly scoped to single-tool-call workflows. Complex, multi-agent reasoning chains are reserved exclusively for the Cloud orchestrator.
    * **Zero-Trust Validation:** All `LangGraph-Lite` tool outputs are strictly validated against embedded `Instructor` JSON schemas locally before being queued for cloud synchronization.
* **Custom / API-Compatible Endpoints:** A generic endpoint configuration supporting standard REST structures. **Security Constraint (SSRF Protection):** All custom endpoint calls must originate directly from the user's desktop client (via the local `UserLLM` router). They are explicitly forbidden from being proxied by the Synapse Cloud backend to prevent Server-Side Request Forgery against internal cloud infrastructure.

### 3. "Test My LLMs" Benchmark & Auto-Configuration
To ensure transparency and put the user in complete control of their AI ecosystem, Synapse provides a diagnostic benchmarking tool directly within the `Settings` module. 
* **The Trigger:** After configuring one or multiple new endpoints, the user manually clicks the **"Test My LLMs"** action button.
* **The Benchmark Suite:** Synapse runs a rapid gauntlet of standardized, hidden prompts against the connected models to measure critical metrics: Schema Adherence (strict JSON output for tool calling), Latency (Time to First Token), and Context Comprehension (accurate data extraction).
* **The Scorecard:** The UI presents a visual scorecard displaying the performance metrics for each tested model, categorizing them into capability tiers (e.g., Tier 1: Agentic Framework capable of managing `Quests`, Tier 2: Conversational RAG limited to chatting and summarizing).
* **Smart Recommendations:** Based on the scorecard, Synapse automatically recommends a preferred configuration for the workspace.
* **The User Override:** The user maintains ultimate authority. If they prefer to force a specific model to handle all tasks regardless of its benchmark score for absolute privacy, they can click "Override & Apply Custom Configuration."

### 4. Synapse as an MCP Server (Outbound Integration)
To further eliminate vendor lock-in, the Synapse Desktop App runs a local Model Context Protocol (MCP) Server. This allows users to expose their Synapse ecosystem to external, third-party AI interfaces.
* **Functionality:** Users can open external desktop clients (like Claude Desktop or Cursor) and point them at the local Synapse MCP port.
* **Exposed Tools:** Synapse securely broadcasts its internal logic as standardized MCP tools, allowing external agents to read specific pages, query the visual Knowledge Graph , or create actionable items in `Quests`.
* **Data Bridge:** The MCP server acts as a secure bridge exclusively for your **Cloud Vaults** and actionable data. It explicitly blocks all external requests attempting to access the air-gapped `Local Vaults`.
* **MCP Access Control:** We will only expose tools that already synix agent has access to, ensuring that external agents can never access data or functions that the user hasn't already authorized for Synix itself.

### 5. Privacy Boundary Management
Because Synapse enforces a strict separation between connected and air-gapped environments, the system manages privacy through definitive UI state changes:
* **Dynamic Visual Indicators:** The `Synix` UI icon dynamically changes state based on the active engine. A distinct color or badge clearly signals whether the system is operating on "100% Local Inference" or if a "Cloud API" is active.
* **The Air-Gap Enforcer (Local Vaults):** If a user opens a `Local Vault`, the Synapse UI actively shifts states. The `Synix` chat panel grays out or minimizes, and an explicit banner is displayed: *"🔒 You are in a Local Vault. To guarantee your privacy, the Synix AI Agent and all cloud integrations are currently disabled."*
* **MCP Auto-Suspend:** If the Synapse `App Lock` triggers due to inactivity or screen sleep, the local MCP server instantly suspends all connections, preventing external apps from polling data while the user is away.

---

## Feature: User Management & Synchronization
This scope defines the foundational backend service responsible for user identity, authentication, the initialization of new workspaces, and the seamless synchronization of **specific, cloud-enabled** modules.

#### 1. Core Principle: A Single, Secure, & Seamless Identity
The primary goal is to create a single, secure user account that makes your **actionable data** (`Quests`, `Calendar`, `Quick Capture`) available on all your devices, with an "offline-first" architecture to ensure the app is always functional. It serves as the gateway to the user's connected mind, guiding them from an uninitialized state to a fully secure, personalized workspace.

#### 2. Core Functionality
* **Authentication & Workspace Initialization:**
    * **Primary Method:** **Google Authentication** will be the method for user sign-up and login.
    * **Session Management:** Securely manage user sessions across the Desktop and Mobile apps via OAuth2 JWT tokens.
    * **First-Time Onboarding:** New users will be routed through a personalized onboarding flow, presenting questions to understand their specific thesis goals, timelines, and fields of study.
    * **Security Setup:** To establish the App-Level Lock, new users must formulate a mandatory Custom Master PIN or Password immediately following Google Authentication.
* **Synchronization Service:**
    * **Backend-For-Frontend (BFF) Architecture:** This is a core requirement. The **Desktop App** operates strictly offline-first (saving locally to SQLite and syncing in the background). The **Mobile App** operates strictly as a "Thin Client" (online-only, reading/writing directly to the Cloud REST API without a local database).
    * **Real-time Cloud Sync:** A central cloud backend that ensures changes made on one device are reflected on all other devices near-instantly.
    * **Cloud Security:** All synced user data utilizes industry-standard Encryption in Transit (HTTPS/TLS) and Encryption at Rest (via the PostgreSQL provider) to ensure privacy while allowing the Cloud AI Agent to securely process tasks and calendar events.
* **Data & Vault Management:**
    * **Privacy by Design:** The sync service securely synchronizes `Cloud Vaults` alongside your actionable modules. However, it is explicitly forbidden from accessing or reading `Local Vaults`, which remain 100% offline and securely encrypted on the host device.
* **Conflict Resolution Strategy (Block-Level LWW & HLC):** To prevent silent data loss during simultaneous offline edits, the Sync Engine utilizes Hybrid Logical Clocks (HLC) to prevent clock-skew, applying the following rules:
    * *Actionable Data (Quests/Calendar):* Standard Last-Write-Wins based on client HLC timestamps.
    * *Quick Capture:* **Append-only data structure; no conflicts possible.**
    * *Cloud Vault Pages (Block-Level Merge):* Pages are treated as arrays of individual blocks (Notion-style). The metadata schema for each block requires: `block_id` (UUID), `parent_page_id`, `hlc_timestamp`, `content_hash` (for fast diffing), and `ordering_index`. If two devices edit different blocks simultaneously, they merge cleanly. If they edit the *exact same* block, LWW applies, but the overwritten block is explicitly preserved in the `Version History` shadow table.

#### 3. Platform Availability
* **Desktop, Mobile Apps:** **Full Access**. These platforms manage the login/logout process and are the primary clients for the synchronization service.

---

## Feature: App Lock & Local Encryption
This scope defines the security protocols for device-level application access and local data encryption, ensuring maximum privacy against unauthorized physical access or external file browsing.

### 1. Core Principle: Zero-Access Outside the App
Synapse must enforce a strict physical security boundary. The application UI must be gated by local authentication, and any data residing on the local file system must be cryptographically locked when accessed outside the Synapse application environment.

### 2. App-Level Lock (Argon2id & DEK/KEK Architecture)
Synapse requires local authentication to access the application UI and decrypt local data. To ensure that users can securely change their Master PIN without permanently losing their Vaults, the local database uses a strictly enforced two-layer key architecture:
* **Data Encryption Key (DEK):** A random 256-bit key generated once at vault creation. This is the actual SQLCipher passphrase used to encrypt the database. The vault database file is *never* re-encrypted. The DEK is never stored in plaintext.
* **Key Encryption Key (KEK):** Derived from the user's custom Master PIN (e.g., 6 digits) via the **Argon2id Key Derivation Function**. The KEK is used exclusively to wrap/encrypt the DEK.
* **Storage & Reset Flow:** The system stores `{argon2_salt, argon2_params, AES-256-GCM(DEK, KEK)}` in a local `vault.meta` file. On a PIN reset, the app decrypts the DEK with the old KEK and re-encrypts it with the newly derived KEK. 
* **Auto-Lock Triggers:** The application will instantly lock when closed. Users can configure an auto-lock timeout (e.g., 1 min, 15 min) for when the app is minimized.


### 3. Absolute Local File Encryption (At-Rest)
To guarantee that data remains unreadable if a bad actor extracts your local files:
* **Encrypted SQLite Database:** The offline database utilizes **SQLCipher** (AES-256). 
* **Encrypted File Attachments:** Local Vault file attachments are encrypted on disk.
* **Key Lifecycle & Memory Purging (Zero-Access):** The moment the App Lock is triggered, the runtime decryption key is **instantly purged from the system's active memory (RAM)**. The database returns to a mathematically secure "At-Rest" state.

### 4. Integration into Existing Modules
* **Settings Module:** This feature will live inside the existing `Data, Sync & Privacy` section, providing a dedicated panel for users to toggle App Lock, choose their authentication method, and set timeout durations.

## Feature: Operating Modes

**1. Full Mode (Default)**
* **Description:** The complete, intelligent Synapse experience utilizing the configured AI Engine (Local Endpoint or Cloud API) to its full extent.

**2. Minimal Mode (Generic Workspace)**
* **Description:** A lightweight, highly performant, and battery-saving state. 
* **Capabilities:** Acts as a global "Kill Switch" for all Artificial Intelligence. All AI API routing across every module is globally disabled. Synapse operates strictly as a traditional, fast, and manual workspace.

---

## Feature: User Onboarding & Offboarding Flows

### How to Onboard a New User
1.  **Authentication Handshake:** Google OAuth2 flow creates the PostgreSQL record.
2.  **Terms & Privacy Consent:** User explicitly accepts EULA and hybrid cloud/local data policy.
3.  **The "Getting to Know You" Flow:** Questionnaire regarding academic goals.
4.  **AI Engine Configuration & Consent:** User configures their intelligence engine. An explicit "Opt-Out" path is provided to disable AI entirely (Minimal Mode).
5.  **Local Cryptographic Setup:** User formulates their Master PIN, generating local runtime decryption keys.
6.  **Workspace Provisioning:** Backend automatically generates a "Welcome to Synapse" guide in the user's `Cloud Vault`.

### How to Handle the Exit of an Existing User (Account Deletion)
The account deletion process is designed to be secure, empathetic, and strictly adhere to privacy standards (the "Right to be Forgotten"):
1.  **The Trigger:** The user navigates to the `Settings` module and clicks the "Danger Zone (Delete Account)" interface.
2.  **Data Export Prompt (Safety Net):** Before proceeding, the UI strongly recommends that the user utilizes the built-in "Backup, Export & Recovery" tools and agreeing to the terms. This ensures they can export their thesis drafts and `Vault` contents into portable formats (like Markdown) before the destructive action occurs.
3.  **Cryptographic Verification:** Because this is a destructive action, it triggers a highly secure, PIN-protected authentication flow. The user must correctly enter their Master PIN/Password to proceed.
4.  **Exit Survey & Emotional UX (New):** The UI transitions to a brief exit screen featuring a subtle, empathetic "sad face" animation. The user is presented with an optional, multiple-choice survey asking for their primary reason for leaving (e.g., "Graduated/Finished Thesis," "Too Complex," "Prefer another tool"). 
5.  **Cloud Wipe (The "Right to be Forgotten"):** Upon final confirmation, the Synapse backend executes a hard delete. It instantly wipes all cloud-synced database records in PostgreSQL (e.g., `Quests`, `Calendar`, `Quick Capture`) and permanently deletes any cloud-hosted file attachments from the object storage.
6.  **The Local Data Warning:** Because `Local Vaults` are strictly governed by offline, zero-access encryption, the cloud server cannot physically wipe the user's host machine. The final UI state must prominently display an explicit warning informing the user that their encrypted `Local Vaults` (SQLite databases and local files) must be manually deleted from their physical hard drive to complete the process.

---

# Tech Stack Choices
Synapse operates on a **Backend-For-Frontend (BFF) Architecture**, providing a strict offline-first environment for the Desktop App and a thin-client experience for the Mobile App. 

## 1. Backend Architecture
* **API Framework: FastAPI** (Asynchronous REST API routing BFF synchronization).
* **Task Queue: Celery + Redis** (Asynchronous background media processing).
* **Authentication: Google OAuth2** (JWT token management).

## 2. Data & Storage Layer
* **Cloud Database: PostgreSQL** (Source of truth for `Quests`, `Calendar`, and `Cloud Vaults`).
* **Local Database: SQLite + SQLCipher** (Provides the offline-first storage engine. It securely stores air-gapped `Local Vaults` and acts as the local offline queue for synced actionable data).
* **Vector Database: pgvector & ChromaDB**
    * **pgvector:** Stores embeddings for all cloud-synced modules. Indexed asynchronously by Celery workers.
    * **ChromaDB:** Used exclusively for local, CPU-only semantic search inside `Local Vaults`. A bundled embedding model indexes content into ChromaDB at write-time. It has zero connection to the AI orchestration layer (LangGraph) and never transmits data externally.
* **Glue between Cloud & Local: SQLModel** (Unified ORM layer).
* **Object Storage: Cloudflare R2 / AWS S3** (Synced file attachments).
* **Caching & Message Broker: Redis**
    * Operates as a **single highly-available instance separated by logical databases** to prevent cache evictions from dropping background tasks (e.g., DB0 for the Celery task broker, DB1 for real-time WebSocket Pub/Sub fan-out, and DB2 for Semantic RAG caching).

## 3. Artificial Intelligence (AI) Stack
Synix operates as an autonomous agentic framework orchestrated in the cloud, dynamically routing to user-configured endpoints.
* **AI Orchestration & Routing:**
    * **LangGraph:** Powers stateful, multi-agent workflows and tool execution.
    * **LiteLLM:** Universal dynamic routing layer standardizing API calls.
    * **Instructor:** Enforces strict structured JSON outputs.
* **Open Integrations & Protocols:**
    * **Model Context Protocol (MCP):** Embedded within the desktop client to securely expose Synapse's cloud-synced tools (e.g., `read_cloud_page`, `create_quest`) to external agents like Cursor, while strictly blocking access to `Local Vaults`.
* **The AI Engines (User-Defined Configuration):**
    * **Local Inference (e.g., Ollama / LM Studio):** Synapse connects to user-managed local ports (e.g., `localhost:11434`) for private processing.
    * **Direct Cloud APIs:** Support for frontier models (Gemini, Claude, GPT-4o) via user API keys.
* **Bundled Edge Utilities (CPU-Only, Offline):**
    * **spaCy:** Lightweight text parsing and intent recognition (NER) to save LLM tokens on simple tasks.
    * **Local Embedder:** A bundled CPU model (e.g., `all-MiniLM-L6-v2`) used exclusively to populate ChromaDB and power the "Related Notes" panel.
    * **Offline Media:** `Whisper.cpp` for instant voice memo transcription and `DocTR` for offline Image-to-Text extraction. 
* **Guardrails Middleware (Pre-Filter):** The Guardrails library is positioned as intercepting middleware *before* data enters the LangGraph state. It acts as an absolute firewall, ensuring any data flagged as "Exclude-from-AI" is redacted before the orchestration layer can process it.
* **Tiered Escalation Pipeline:** To reduce token costs by up to 80% and minimize latency, Synapse employs a strict escalation path for natural language commands:
    * **Tier 0 (Free/Instant):** `spaCy` / Regex intercepts simple commands (e.g., "Remind me at 5pm").
    * **Tier 2 (Fast SLM):** Ambiguous routing is passed to a cheap Function-Calling SLM.
    * **Tier 4 (Heavyweight):** Only deep reasoning tasks or complex multi-agent workflows are escalated to frontier models like GPT-4o.
* **Semantic Response Cache:** Repeated RAG queries are cached in Redis using a hash of the query embedding + source document versions, providing instant answers for repeated questions.

### Generative Brains Models
| Model Category | Core Capability & Behavior | General Sample Examples |
| --- | --- | --- |
| Type 1: Ultra-Lightweight SLMs | Extremely fast, runs on edge/CPU. Low reasoning. | Qwen 2.5, Llama 3.2 (1B), Gemma 2 |
| Type 2: Function-Calling SLMs | Hyper-specialized for outputting exact JSON tool commands. | Gorilla, NexusRaven-V2, Hermes 3 |
| Type 3: Lightweight / Structured | Fast, capable of following strict schemas and handling moderate RAG. | Llama 3.1 (8B), Phi-4, Claude 3.5 Haiku |
| Type 4: Heavyweight / Reasoning | Elite reasoning, multi-step logic. Slow and compute-heavy. | GPT-4o, Claude 3.5 Sonnet, Llama 3.1 (70B) |
| Type 5: Vision-Language Models | Can "see" an image and reason about it in natural language. | LLaVA, GPT-4o Vision |

#### AI Features Map (Cloud-Vaults & Synced Data Only)
| Module | AI Feature Name | Description | Tech Used |
| --- | --- | --- | --- |
| Quests | NLP Capture | Parses typed "Quick Add" inputs to automatically set task properties. | Regex + NER |
| Quests | Proactive Planning | Suggests tasks to add to "My Day" based on upcoming deadlines. | Rule-based Heuristics |
| Quests | Action Item Extraction | Scans notes to find actionable items and presents suggested tasks. | Type 3: Lightweight / Structured LLM |
| Quests | Voice Management | Create, update, and manage tasks using voice commands. | Bundled Models (Whisper.cpp) + Type 4: Heavyweight |
| Calendar | NLP Event Creation | Create calendar events by typing natural language commands. | Type 4: Heavyweight / Reasoning |
| Calendar | Proactive Scheduling | Scans high-priority Quests and suggests booking time blocks. | Rule-based Heuristics |
| Calendar | Conversational Schedule | Ask the AI about your schedule or instruct it to move meetings. | Type 2: Function-Calling SLMs |
| Capture | Image-to-Text (OCR) | Extracts text from captured images or photos. | Bundled Models (DocTR / PaddleOCR) |
| Capture | "Smart Memo" | Parses voice memos to auto-create tasks, events, or notes. | Bundled Models (Whisper.cpp) + Type 3: Lightweight |
| Capture | Text-to-Speech | Reads saved text content aloud using natural voices. | OS-Native / API Text-to-Speech |
| Vaults | Conversational RAG | Reads and analyzes content across Cloud Vaults to answer questions. | Embedding Models + Type 4: Heavyweight |
| Vaults | Trust Through Citation | Appends footnotes with clickable links back to source Pages. | Embedding Models + Type 4: Heavyweight |
| Vaults | Writer's Assistant | Rephrases text, checks for clarity, and makes corrections. | Type 3: Lightweight / Structured LLM |
| Vaults | Fact Check | Verifies the accuracy of highlighted text against notes or the web. | Embedding Models + Type 4: Heavyweight |
| Vaults | Smart-Filing & Tagging | Proactively suggests Folder and Tags for newly created Pages. | Embedding Models / Vector Search |
| Vaults | Proactive Surfacing | Populates a "Related Notes" panel with semantically similar Pages. | Embedding Models (Dense) |
| Vaults | Automatic Context Linking| Suggests linking new calendar events to relevant notes. | Embedding Models + Type 3: Lightweight |
| Synix | Multi-Step Agency | Executes chained, complex commands spanning multiple modules. | Type 4: Heavyweight + LangGraph |
| Cortex | "Test My LLMs" Benchmark | Rapid prompt gauntlet to score models on Schema Adherence. | Instructor (JSON Schema validation) |
| Cortex | MCP Server Outbound | Exposes Synapse cloud-synced tools to external AI interfaces. | Backend Routing (FastAPI / MCP Protocol) |

## 4. Frontend Client Architecture
* **Desktop App: Tauri + React**
Acts as the "Primary Command Center" with Full CRUD access. Tauri bundles the React UI with the SQLite database for a native, offline-first experience.
* **Mobile App: React Native**
Operates strictly as a "Thin Client" (online-only, reading/writing directly to the Cloud REST API). It provides full access to Quests, Calendar, and Quick Capture, but read-only access to Cloud Vaults.

## 5. Quality Assurance (QA)
* **Backend Testing:** Pytest + FastAPI TestClient.
* **AI Debugging:** LangSmith provides observability for cloud workflows. **Crucially, a custom redaction callback handler strips all Vault content from the logs before transmission.**
## 6. Cloud Infrastructure & DevOps
* **Primary Hosting & Compute:** Railway (PaaS).
* **CI/CD:** GitHub Actions.
* **Containerization:** Docker.
* **Cloud Security:** HTTPS/TLS in transit, PostgreSQL Encryption at rest, Row Level Security (RLS) enabled.

## 7. Planning & Development Environment
* **Planning:** FigJam & GitHub Projects.
* **Development OS:** Linux (Ubuntu) dual-booted with Windows.
* **IDE:** Google Anti-Gravity.
* **AI Assistance:** Gemini Pro for verifiable "Vibe Coding".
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
* **Contextual Capture (Smart Trigger):**
    * While in any `Page` or `canvas` (note) on the **Desktop App**, the user can type a trigger like `/[]: do research on this`.
    * This action automatically captures the task.
    * The app will then prompt the user for additional details (like deadline, collection, etc.).
    * Upon confirmation, the task is added to the central Quests list and synced.
    * Crucially, this task will retain a permanent, non-editable **"Link to Origin"**, allowing you to click it (on desktop) and instantly navigate back to the exact line in the note where it was created.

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
* **Cheering Section:** Displays short, gamified micro-messages (e.g., “XP +10”, “Streak secured”) when a habit is completed. Powered by a small local embedding model like all-MiniLM-L6-v2, running entirely on CPU for fast, offline, and privacy-safe feedback. Falls back to simple random selection if embeddings are unavailable.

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
    * **Example:** "Schedule thesis defense review for Friday at 2 pm with Dr. Smith".

### 4. Interface & Views

* **Multiple Views:** Users can switch between familiar calendar layouts to see both immediate details and the bigger picture.
    * **Day View**
    * **Week View**
    * **Month View**

### 5. Notifications

* **Customizable Reminders:** Users can set and receive intelligent, customizable notifications for upcoming events to stay on track.

### 6. Integrations with other Synapse Modules

* **Quests Integration:** Ability to *optionally* display tasks from your `Quests` module that have a specific deadline directly on the calendar for a unified view of your schedule.
* **Data Bank Integration (Desktop-Only):** Ability to link calendar events to specific `Pages` or `Canvases` in your `Data Bank` for context (e.g., link the "Thesis Defense" event to your "Final Draft" page).
* **AI Agent Integration:** The `Synapse AI Agent` can "Control Your Chrono View". Users can ask, "What does my schedule look like tomorrow afternoon?" or "Move my 2pm meeting to 3pm."
* **Proactive Task Scheduling:** This connects Quests to your Calendar View. The AI will see high-priority tasks in your Quests list and proactively suggest booking time in your Calendar to complete them. Example: "Your Quest 'Submit first draft' is due in 3 days. Your calendar is 70% free tomorrow. Would you like me to book a 2-hour 'Deep Work' block to work on it?"

### 7. Platform Availability

* **Desktop App:** **Full Access** (View, create, edit, and manage events).
* **Mobile App:** **Full Access** (View, create, edit, and manage events).
* **Synapse AI Agent:** **AI Access** (The AI can read, create, and modify calendar events via voice/text command).

---

## Feature: Sectograph

scope Definition: Sectograph (Part of Chrono View). This scope defines the `Sectograph` module, which is the primary visual planner for your `Chrono View`. It transforms your schedule into an intuitive, at-a-glance clock face, helping you _see_ your time and how you allocate your focus.

### 1. Core Principle: Visualizing Your Day

The Sectograph is a 12 or 24-hour visual planner that displays your day as a clock face or pie chart. It is not a separate calendar; it is a _visual projection_ of the events from your `Calendar View` and other Synapse modules onto this clock interface.

### 2. Core Functionality

- **Event Visualization:** All events from your `Calendar View` (which syncs with Google Calendar) are automatically displayed as colored arcs or sectors on the clock dial.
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

* **Desktop App:** **Full Access** (Global shortcut for internal content, and a full viewer for all saved content).
* **Mobile App:** **Full Access** (Primary on-the-go tool for all capture types, including sharing from other apps).

---

## Feature: Vaults
Vaults (The Data Bank). This scope defines the `Vaults`, which are the core containers for your unified knowledge base. This is the central "brain" of Synapse, designed to capture, organize, and connect all your work, from simple notes to complex visual mind-maps.

### 1. Core Principle: A Hybrid Knowledge Base
Vaults are the primary containers for your work. To balance modern convenience with absolute privacy, Synapse strictly separates Vaults into two distinct pipelines:
* **Cloud Vaults:** Cloud-synced folders. Data is encrypted in transit and at rest in the cloud database. These are ideal for general notes, reading lists, and cross-device access.
* **Local Vaults:** Private, offline-only folders. Data is encrypted locally on the device's hard drive and is explicitly **invisible** to the cloud sync service. These are designed for highly sensitive, proprietary thesis data.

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

These are the powerful features that make Vaults more than just folders.

* **Knowledge Graph Features:**
    * **Visual Node Intelligence:** Nodes on the graph can change size based on connections or word count and have automatic icons/colors.
    * **Meaningful Connections:** The ability to define the *type* of link between notes (e.g., "supports," "refutes," "is an example of").
    * **Temporal Analysis (Time Machine):** A timeline slider to see how your knowledge graph has evolved over time.
    * **Advanced Filtering & Pathfinding:** A query bar to filter the graph (e.g., show only notes with a 'Thesis' tag) and find the shortest path between two ideas.

* **Core System Features:**
    * **Version History:** A Git-like history for every Page and Canvas. This includes automatic snapshots, user-created "Named Milestones" with commit-like messages, and a "diff" view to see changes.
    * **Security & Privacy:** End-to-end encryption is standard for all data.
    * **Offline First:** Full offline access is built-in. All changes are saved locally and synced seamlessly when you're back online.

### 5. AI & Module Integrations

This section defines how the `Vaults` module interoperates with the `Synapse AI Agent` and other modules to create an intelligent, automated workspace.

#### A. Synapse AI Agent Integration
This defines the AI's core abilities when interacting with `Vault` content.

* **Deterministic Conversational RAG:** The AI can read, summarize, and analyze all content within your Vaults to answer your questions. **To maintain academic rigor, the AI is strictly prompted to prioritize deterministic retrieval (extracting direct quotes and facts) over generative summarization.**
* **Trust Through Citation (Mandatory):** Every AI answer MUST be accompanied by footnotes with clickable links back to the source `Pages` or `Canvases`. Uncited claims are treated as hallucinations and flagged.
* **Writer's Assistant:** The AI can rephrase text, check clarity, and make corrections on any `Page`.
* **Fact Check:** An AI tool to verify the accuracy of highlighted text against your notes or the web.
* **Private Pages:** A toggle for sensitive notes (marked with a 🔒) that will "Exclude from AI" analysis.

#### B. Vault-Native AI (Automated Organization)
These are proactive AI features that work in the background to manage your `Vaults` automatically.

These are proactive AI features that work in the background to manage your `Vaults`. **Crucially, to protect the user's focus state, these suggestions appear as subtle, dismissible UI hints (e.g., a muted icon or a small side-panel), never as intrusive popups.**
* **Smart-Filing & Tagging:** When you create a new `Page` (especially from `Quick Capture`), the AI will read the content and proactively suggest a `Folder` and relevant `Tags` via a passive one-click approval button.
* **Proactive Connection Surfacing:** As you are *writing* a `Page`, the AI will have a "Related Notes" side-panel. It will asynchronously scan your entire `Vault` and surface links to other `Pages` that are semantically similar.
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
* **AI Agent:** The AI has read/write access to Vaults, restricted by its operating mode (Cloud AI processes Cloud Vaults; Local AI processes Local Vaults).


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
    * **Behavior:** Overrides Do-Not-Disturb (DND) settings; persists on-screen until explicitly acknowledged.
    * **Audio/Haptic:** **Signal** tone paired with a continuous, sharp haptic pulse.
* **Priority 2: Actionable (Standard)**
    * **Triggers:** Reminders for tasks in `Quests` with immediate deadlines or upcoming `Calendar View` events.
    * **Behavior:** Delivers via Push Notification on mobile and In-App toast on desktop; respects active DND states.
    * **Audio/Haptic:** User's universally selected **Resonating Tone** (e.g., Melodic, Stringed) with a standard haptic rhythm.
* **Priority 3: Contextual (Passive)**
    * **Triggers:** `Synix` suggestions for tagging, filing, or "Knowledge Graph" connection discoveries.
    * **Behavior:** Surfaces silently in the In-App Notification Center. Does not trigger immediate push alerts; batched into Scheduled Digests.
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

* **Desktop App:** **Full Access**. Houses the primary Notification Center, manages granular Notification Preferences (including velocity throttling thresholds), and displays in-app toasts.
* **Mobile App:** **Full Access**. Receives Push Notifications, executes corresponding haptic patterns, and provides on-the-go quick actions.
* **Synix AI Agent:** **Full Access**. Uses notifications to deliver advice and can modify audio/DND settings via user voice commands.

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
    * **Local Vaults (Desktop Only):** Manage your local directory paths and trigger manual re-indexing for the local AI engine.
    * **Backup, Export & Recovery:** Options to export your entire workspace (cloud-synced and local data) into portable, non-proprietary formats (e.g., Markdown bundles, JSON, CSV) to guarantee data portability and provide manual recovery fallbacks.
    * **Privacy Defaults:** Set your default security posture, such as forcing the "Exclude from AI" 🔒 toggle to be ON by default for all newly created pages.

* **Open Cortex (AI Hub)**
    * Configure your active AI Engines (Local Inference, Cloud APIs, etc.).
    * Run the "Test My LLMs" diagnostic benchmark.

### 3. Platform Availability

* **Desktop App:** **Full Access**. 
* **Mobile App:** **Partial Access**. Will include essential settings like Notifications, Account Management, and Data Sync, but will omit desktop-only hardware settings like `Local Vaults` configuration and Local AI port mapping.

---

## Feature: Synix Agent
This scope defines **Synix**, the autonomous, conversational partner that functions as the central operating system for the entire Synapse ecosystem. It is designed to be the J.A.R.V.I.S. for your work, not only by executing commands but by proactively *traversing*, *digesting*, and *acting on* your knowledge.

It operates on a **Hybrid AI Model**:
* **Local AI (Desktop):** Has full access to local `Vaults` for deep RAG, analysis, and knowledge surfacing.
* **Cloud AI (All Platforms):** Has access to cloud-synced modules (`Quests`, `Calendar`, `Quick Capture`) to act as a convenience layer.

### 1. Core Principle: The Autonomous Conversational OS

Synix is not a chatbot. It is an **autonomous agent** with **agency**. It can understand complex, multi-step commands and execute them across all modules. It also runs scheduled, background tasks to manage and curate your knowledge on its own.

### 2. The Synix Interface

* **Dual Modality:** A dedicated interface to switch between **typing** and a hands-free **voice agent**.
* **Proactive Notifications:** Synix will push its digested insights to you via the (cloud-synced) **Notification** center, the "My Day" view, and **push notifications** to your mobile app at scheduled times.

### 3. Core Capabilities (The "Jarvis" Layer)

This is how Synix "traverses" the app to "do what you say".

* **Multi-Step Agency:** Synix can understand and execute complex, chained commands that span multiple modules.
    * **Example (Hybrid Command on Desktop):** "Synix, find my notes from the last 3 days tagged 'Thesis,' summarize them, create a new `Quest` to 'Write first draft' due next Monday, and book a 2-hour 'Deep Work' block on my `Calendar` for tomorrow afternoon."
* **Data Bank (`Vaults`) Control (Desktop-Only):**
    * **Writer's Assistant & Fact Check:** Rephrase, correct, or verify any text on a `Page`.
    * **Conversational RAG:** Answer complex questions by reading, analyzing, and summarizing content from your `Vaults`.
    * **Connection Discovery:** Answer questions like, "What are the main conflicts between my note on 'Theory A' and my saved 'Paper B'?".
* **`Quests` (Tasks) Control (Cloud-Enabled):**
    * **NLP Capture:** "Create a high-priority Quest to 'Submit the first draft' for next Monday and remind me on Sunday evening".
* **`Calendar` Control (Cloud-Enabled):**
    * **NLP Management:** "Schedule 'Thesis Defense Review' for Friday at 2 pm with Dr. Smith".

### 4. The Proactive Intelligence Layer

This is where Synix works for you, even when the app is closed.

#### A. Real-Time Proactive Assistance (Instant Actions)
These are *instant* reactions to your actions.

* **"Smart Memo" Processing (Cloud-Enabled):** When you save a `Quick Capture` voice memo, Synix instantly parses the *intent* and automatically creates the relevant `Quests`, `Calendar` events, and `Vault` pages.
* **Automated Organization (Desktop-Only):** When you save a new `Page`, Synix *instantly* suggests the correct `Folder` and `Tags`.

#### B. Automated Knowledge Digestion (Scheduled Actions)
Synix runs scheduled background tasks to "digest" your knowledge. To respect the physical boundary between cloud and local data, these tasks are split into two distinct execution environments:

* **Cloud Digestion (Celery Workers):** Background workers in the cloud routinely scan your synced actionable data (`Quests`, `Calendar`, `Cloud Vaults`) to curate the weekly "Synix Digest" and push notifications.
* **Local Digestion (On-Device Scheduler):** An internal background scheduler within the Desktop App uses your local AI (e.g., Ollama) to securely scan your `Local Vaults` for conflicting information, outdated notes, or duplicates. **Crucially, this local digestion only runs during system idle time while the Synapse App is actively UNLOCKED.** If the App Lock engages, all local background AI tasks are instantly suspended to protect the encrypted database.

### 5. Core Technology Principles

* **Trust Through Citation (Desktop-Only):** Every answer Synix provides is accompanied by footnotes with clickable links to your source notes.
* **Privacy & Control:** Synix will respect all "Exclude from AI" 🔒 toggles on `Pages`.

### 6. Platform Availability

* **Desktop, Mobile Apps:** **Full Access**. (The interface is available on all platforms, but local-only AI features are disabled when not on desktop).

---

## Feature: Open Cortex (Modular AI Integrations)
Bring Your AI into the application & Open Integrations

This scope defines the `AI Engine Hub` and `Open Integrations` module. Rather than locking users into a single AI provider, Synapse transforms `Synix` into an autonomous agentic framework  powered by the user's LLM of choice. It also turns Synapse into an interoperable platform by acting as a secure Model Context Protocol (MCP) Server for external applications.

### 1. Core Principle: The Extensible AI Framework

`Synix` provides the "brain structure"
the prompts, RAG pipelines, conversational memory, and database access tools—but the user selects the "engine" (the LLM) that processes the data. This guarantees ultimate flexibility, future-proofing, and absolute privacy control over your connected mind.

### 2. The AI Engine Hub (Connection Endpoints)

Within the `Settings` module, users can configure the active intelligence powering their workspace through four distinct connection pathways:

* **Synapse Cloud (Default):** A frictionless, out-of-the-box hosted option for users who do not want to configure their own APIs or local servers.
* **Direct Cloud APIs:** Direct connection via API keys to frontier models (e.g., OpenAI, Anthropic, Gemini, Groq) for maximum reasoning capabilities.
* **Local Inference (Ollama / LM Studio):** A local host port connection (e.g., `http://localhost:11434`) ensuring zero data ever leaves the user's machine.
* **Custom / API-Compatible Endpoints:** A generic endpoint configuration supporting standard REST structures, allowing users to connect to private remote servers or bespoke enterprise solutions.

### 3. "Test My LLMs" Benchmark & Auto-Configuration

To ensure transparency and put the user in complete control of their AI ecosystem, Synapse provides a diagnostic benchmarking tool directly within the `Settings` module. 

* **The Trigger:** After configuring one or multiple new endpoints, the user manually clicks the **"Test My LLMs"** action button.
* **The Benchmark Suite:** Synapse runs a rapid gauntlet of standardized, hidden prompts against the connected models to measure critical metrics: Schema Adherence (strict JSON output for tool calling), Latency (Time to First Token), and Context Comprehension (accurate data extraction).
* **The Scorecard:** The UI presents a visual scorecard displaying the performance metrics for each tested model, categorizing them into capability tiers (e.g., Tier 1: Agentic Framework capable of managing `Quests`, Tier 2: Conversational RAG limited to chatting and summarizing).
* **Smart Recommendations:** Based on the scorecard, Synapse automatically recommends a preferred configuration for the workspace (e.g., suggesting a Cloud API for background digestion and a Local Model for private RAG).
* **The User Override:** The user maintains ultimate authority. If they prefer to force a specific model to handle all tasks regardless of its benchmark score for absolute privacy, they can click "Override & Apply Custom Configuration."

### 4. Synapse as an MCP Server (Outbound Integration)

To further eliminate vendor lock-in, the Synapse Desktop App runs a local Model Context Protocol (MCP) Server. This allows users to expose their Synapse ecosystem to external, third-party AI interfaces.

* **Functionality:** Users can open external desktop clients (like Claude Desktop or Cursor) and point them at the local Synapse MCP port.
* **Exposed Tools:** Synapse securely broadcasts its internal logic as standardized MCP tools, allowing external agents to read specific pages, query the visual Knowledge Graph , or create actionable items in `Quests`.
* **Decryption Bridge:** The MCP server securely bridges the gap between Synapse's encrypted `Local Vaults`  and the external agent, handling SQLCipher decryption  in-memory via the user's active session keys.

### 5. Privacy Boundary Management

Introducing external Cloud APIs to highly secure `Local Vaults`  introduces necessary friction. Synapse manages this through visual UI indicators and explicit consent mechanisms:

* **Dynamic Visual Indicators:** The `Synix` UI icon dynamically changes state based on the active engine. A distinct color or badge clearly signals whether the system is operating on "100% Local Inference" or if a "Cloud API" is active.
* **The Vault Consent Wall:** If a user is operating on a Cloud API and asks `Synix` to analyze a private `Local Vault`, `Synix` will halt the execution and display a standard confirmation toast warning that the action requires sending encrypted local data to a third-party server.
* **MCP Auto-Suspend:** If the Synapse `App Lock` triggers  due to inactivity or screen sleep, the local MCP server instantly suspends all connections, preventing external apps from polling data while the user is away.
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
    * **Privacy by Design:** The sync service is **explicitly forbidden** from accessing, reading, or syncing the user's `Vaults`. `Vaults` are 100% local-only.
    * **Module Sync:** This service is responsible for syncing **only** the following shared modules: `Quests`, `Calendar View`, `Quick Capture`, and `Notifications`.

#### 3. Platform Availability

* **Desktop, Mobile Apps:** **Full Access**. These platforms manage the login/logout process and are the primary clients for the synchronization service.

---

## Feature: App Lock & Local Encryption
This scope defines the security protocols for device-level application access and local data encryption, ensuring maximum privacy against unauthorized physical access or external file browsing.

### 1. Core Principle: Zero-Access Outside the App
Synapse must enforce a strict physical security boundary. The application UI must be gated by local authentication, and any data residing on the local file system must be cryptographically locked when accessed outside the Synapse application environment.

### 2. App-Level Lock (Argon2id Security)
Synapse requires local authentication to access the application UI and decrypt local data. An unlocked host device does not mean unlocked Synapse data.
* **Authentication Method:** Utilizes a user-defined Custom Master PIN (e.g., 6 digits) or Password.
* **Cryptographic Hardening (Argon2id):** To prevent GPU brute-force attacks against the local database, the user's Master PIN is passed through an **Argon2id Key Derivation Function**. This mathematically stretches the simple PIN into a cryptographically secure 256-bit key.
* **Auto-Lock Triggers:** The application will instantly lock when closed. Users can configure an auto-lock timeout (e.g., 1 min, 15 min) for when the app is minimized or the OS goes to sleep.
* **Recovery Flow:** Secured via Gmail OTP. 

### 3. Absolute Local File Encryption (At-Rest)
To guarantee that data remains unreadable if a bad actor extracts your local files:
* **Encrypted SQLite Database:** The offline database utilizes **SQLCipher** (AES-256). 
* **Encrypted File Attachments:** Local Vault file attachments are encrypted on disk.
* **Key Lifecycle & Memory Purging (Zero-Access):** The moment the App Lock is triggered (via timeout or app close), the runtime decryption key is **instantly purged from the system's active memory (RAM)**. The local AI background processes are also instantly suspended. The database returns to a mathematically secure "At-Rest" state until the PIN is re-entered.

### 4. Integration into Existing Modules
* **Settings Module:** This feature will live inside the existing `Data, Sync & Privacy` section, providing a dedicated panel for users to toggle App Lock, choose their authentication method, and set timeout durations.

### Feature: Operating Modes
This scope defines the global performance states of the Synapse application. To accommodate different hardware capabilities and battery requirements, the application operates in two distinct modes.

**1. Full Mode (Default)**
* **Description:** The complete, intelligent Synapse experience. 
* **Capabilities:** All system features are active. `Synix` runs background knowledge digestion, proactive UI panels (like related notes) are visible, and the application utilizes the configured AI Engine (Local or Cloud) to its full extent.

**2. Minimal Mode (Generic Workspace)**
* **Description:** A lightweight, highly performant, and battery-saving state. 
* **Capabilities:** Acts as a global "Kill Switch" for all Artificial Intelligence. 
    * All AI features across every module (`Vaults`, `Quests`, `Quick Capture`, `Calendar`) are completely disabled. 
    * Local AI sidecars (e.g., Ollama) are suspended to free up CPU/VRAM.
    * Synapse operates strictly as a traditional, fast, and manual note-taking and task-management application. 

## Feature: User Onboarding & Offboarding Flows

### How to Onboard a New User

When a new user launches Synapse, the system will execute the following step-by-step onboarding protocol to transition them from an uninitialized state to a fully secure, personalized workspace:

1.  **Authentication Handshake:** The user authenticates via the Google OAuth2 flow. The API backend verifies the credentials, creates a new entry in the PostgreSQL `User` table, and issues the initial OAuth2 JWT tokens.
2.  **Terms & Privacy Consent (New):** The user is presented with the application's End User License Agreement (EULA) and Privacy Policy. They must explicitly accept these policies, acknowledging the hybrid nature of their data (cloud-synced actionable data vs. local-only Vaults).
3.  **The "Getting to Know You" Flow:** The app presents a tailored questionnaire to capture metadata regarding their academic journey (e.g., thesis topic, primary academic field, target defense date).
4.  **AI Engine Configuration & Consent (New):** The user is introduced to the `Open Cortex` AI hub. They are given the choice to configure their intelligence engine (Cloud API or Local Inference). **Crucially, an explicit "Opt-Out" path is provided. If the user does not want to use AI, they can select "Disable AI," which will permanently set their workspace to `Minimal Mode`**. In this mode, Synapse operates strictly as a traditional, highly performant manual workspace with all AI features globally disabled.
5.  **Local Cryptographic Setup:** The user formulates their mandatory Custom Master PIN or Password. This generates the local runtime decryption keys required to unlock SQLCipher and local file encryption.
6.  **Workspace Provisioning:** The backend utilizes the gathered user data to initialize the ecosystem. It automatically generates a default "Welcome to Synapse" `Page` or `Canvas` user guide, placing it securely inside the user's `Cloud Vault`.

---

### How to Handle the Exit of an Existing User (Account Deletion)

The account deletion process is designed to be secure, empathetic, and strictly adhere to privacy standards (the "Right to be Forgotten"):

1.  **The Trigger:** The user navigates to the `Settings` module and clicks the "Danger Zone (Delete Account)" interface.
2.  **Data Export Prompt (Safety Net):** Before proceeding, the UI strongly recommends that the user utilizes the built-in "Backup, Export & Recovery" tools and agreeing to the terms. This ensures they can export their thesis drafts and `Vault` contents into portable formats (like Markdown) before the destructive action occurs.
3.  **Cryptographic Verification:** Because this is a destructive action, it triggers a highly secure, PIN-protected authentication flow. The user must correctly enter their Master PIN/Password to proceed.
4.  **Exit Survey & Emotional UX (New):** The UI transitions to a brief exit screen featuring a subtle, empathetic "sad face" animation. The user is presented with an optional, multiple-choice survey asking for their primary reason for leaving (e.g., "Graduated/Finished Thesis," "Too Complex," "Prefer another tool"). 
5.  **Cloud Wipe (The "Right to be Forgotten"):** Upon final confirmation, the Synapse backend executes a hard delete. It instantly wipes all cloud-synced database records in PostgreSQL (e.g., `Quests`, `Calendar`, `Quick Capture`) and permanently deletes any cloud-hosted file attachments from the object storage.
6.  **The Local Data Warning:** Because `Local Vaults` are strictly governed by offline, zero-access encryption, the cloud server cannot physically wipe the user's host machine. The final UI state must prominently display an explicit warning informing the user that their encrypted `Local Vaults` (SQLite databases and local files) must be manually deleted from their physical hard drive to complete the process.

## Other Features
* Option to disable AI features in every module.
* Also option to disable AI features for specific vaults, pages, or collections.

# Tech Stack Choices
Synapse is an intelligent workspace and sidekick designed to support users through every stage of their research thesis. It operates on a **Backend-For-Frontend (BFF) Architecture** , providing a strict offline-first environment for the Desktop App and a thin-client experience for the Mobile App. The system utilizes a **Hybrid AI Model** featuring both local desktop processing for private data and cloud processing for synced modules.

## Outline:
* Backend
* Data bases
* AI
* Frontend
* QA
* Cloud
* Planning & Development

---

## 1. Backend Architecture

The backend is designed as a Python-based Modular Monolith, serving as the central synchronization and routing hub.

* **API Framework: FastAPI**
Serves as the high-performance, asynchronous REST API. It handles the Backend-For-Frontend (BFF) routing , ensuring changes made on one device are reflected across all devices near-instantly.

* **Task Queue: Celery + Redis**
Manages asynchronous background processing. This is critical for Synix's "Proactive Intelligence Layer," running scheduled background tasks for "Automated Knowledge Digestion" without blocking the main API thread.

* **Authentication: Google OAuth2**
The primary method for user sign-up, login, and secure session management via JWT tokens across both Desktop and Mobile apps.

## 2. Data & Storage Layer

The database strategy strictly separates cloud-synced actionable data from private, local knowledge data.

* **Cloud Database: PostgreSQL**
The primary source of truth for all cloud-synced modules, specifically `Quests`, `Calendar View`, `Quick Capture`, and `Notifications`.

* **Local Database: SQLite**
Provides the offline-first storage engine for the Desktop App. It is used exclusively for private "Local Vaults," which the cloud sync service is explicitly forbidden from accessing.

* **Vector Database: pgvector & ChromaDB**
Stores mathematical embeddings of text to support rapid semantic search and AI retrieval. **pgvector** is used for cloud-synced modules, while **ChromaDB** provides a high-performance, on-device vector store for private "Local Vaults."

* **Caching & Message Broker: Redis**
Acts as the in-memory message broker for Celery workers and provides high-speed caching for real-time synchronization.

* **Glue between Cloud & Local: SQLModel**
Provides a unified ORM (Object-Relational Mapping) layer to define data schemas once and deploy them seamlessly to both the cloud PostgreSQL and local SQLite databases.

* **Object Storage: Cloudflare R2 / AWS S3**
Required to store user file attachments (up to 10 MB) and photos captured via the Quick Capture module.

## 3. Artificial Intelligence (AI) Stack

Synix operates as an autonomous agentic framework. Rather than a hardcoded chatbot, Synapse acts as the intelligence orchestrator, allowing users to plug in their preferred models via an open architecture. 

* **AI Orchestration & Routing:**
    * **LangGraph:** Powers the stateful, multi-agent workflows, allowing `Synix` to execute complex, chained commands that span multiple modules.
    * **LiteLLM:** Acts as the universal dynamic routing layer. It standardizes API calls, allowing the backend to instantly switch between the user's configured endpoints (e.g., local Ollama port, direct OpenAI keys, or custom enterprise URLs) without altering the core codebase.
    * **Instructor:** Enforces strict structured outputs (JSON) from the LLMs. This is critically used during the **"Test My LLMs"** auto-calibration sequence to stress-test a connected model and determine if it is capable of Agentic tool-calling (Tier 1) or limited to Conversational RAG (Tier 2).

* **Open Integrations & Protocols:**
    * **Model Context Protocol (MCP) Python SDK:** Embedded within the FastAPI sidecar to spin up a secure, local MCP server. This safely exposes Synapse's internal tools (e.g., `read_vault_page`, `create_quest`) to external desktop clients like Claude Desktop or Cursor, handling SQLCipher decryption entirely in-memory.

* **Knowledge Retrieval & Memory:**
    * **LlamaIndex:** Manages the ingestion and indexing of complex documents and hierarchical data within the `Vaults`.
    * **GraphRAG:** Builds a visual Knowledge Graph that shows connections between `Pages` and `Canvases`.

* **The AI Engines (User-Defined Configuration):**
    * **Ollama / llama.cpp:** A local inference and acceleration layer running as a sidecar service. It enables users to leverage their host machine’s GPU for 100% private, on-device data processing (e.g., running Gemma 3 or Phi-4).
    * **Direct Cloud APIs:** Support for heavyweight frontier models (Gemini, Claude, GPT-4o) via user-provided API keys for maximum reasoning capabilities on non-sensitive tasks.

* **Traditional NLP & Utilities:**
    * **spaCy:** Handles lightweight text parsing, keyword extraction, and intent recognition to save LLM tokens on simple tasks.
    * **Whisper.cpp:** Provides fast, local auto-transcription for voice memos captured in the `Quick Capture` module.
    * **PaddleOCR:** Powers the Image-to-Text extraction from photos and captured images.

* **Guardrails & Privacy:**
    * **Guardrails Rules & Agent:** Ensures AI outputs remain safe, deterministic, and strictly within the user's defined privacy settings (respecting the "Exclude from AI" 🔒 toggle and the Vault consent wall).

### Generative Brains Models
| Model Category | Core Capability & Behavior | Underlying Technique / Architecture | General Sample Examples | Best Use Case in Synapse |
| --- | --- | --- | --- | --- |
| Type 1: Ultra-Lightweight SLMs | < 3B Parameters. Extremely fast, runs on edge/CPU. Low reasoning, high hallucination risk if context is long. | Sparse Attention, Highly Quantized Transformers (GGUF/INT4) | Qwen 2.5 (0.5B/1.5B), Llama 3.2 (1B), Gemma 2 (2B) | Fast conversational filler, basic intent routing, offline mobile fallback. |
| Type 2: Function-Calling SLMs | 1B - 7B Parameters. Hyper-specialized. Terrible at chatting, but perfect at outputting exact JSON tool commands. | Supervised Fine-Tuning (SFT) specifically on API documentations. | Gorilla, NexusRaven-V2, Hermes 3 | Deciding which tool to use (e.g., parsing a user query into a Calendar JSON). |
| Type 3: Lightweight / Structured LLM | 7B - 14B Parameters. Fast, capable of following strict JSON schemas and handling moderate RAG context. | Dense Transformers, Fine-tuned for Instruction Following | Llama 3.1 (8B), Phi-4, Mistral v0.3, Claude 3.5 Haiku | Action item extraction, basic tool calling, single-document Q&A. |
| Type 4: Heavyweight / Reasoning | 70B+ Parameters. Elite reasoning, multi-step logic, and deep context windows. Slow and compute-heavy. | Mixture of Experts (MoE), Massive Dense Transformers | GPT-4o, Claude 3.5 Sonnet, Llama 3.1 (70B) | Multi-agent orchestration, complex code generation, resolving conflicting vault data. |
| Type 5: Vision-Language Models (VLMs) | Can "see" an image and reason about it in natural language. | Multimodal Transformers (Image Patches + Text Tokens) | LLaVA, Qwen-VL, GPT-4o Vision | Summarizing screenshots of charts, understanding complex whiteboard diagrams. |

### The Bridge Models
| Model Category | Core Capability & Behavior | Underlying Technique / Architecture | General Sample Examples | Best Use Case in Synapse |
| --- | --- | --- | --- | --- |
| Embedding Models (Dense) | Converts text/images into high-dimensional vectors. Captures semantic meaning rather than exact words. | Contrastive Learning, Bi-Encoders | text-embedding-3-small, nomic-embed-text | Powering the "Related Notes" panel and initial vector database semantic search. |
| Re-Rankers (Cross-Encoders) | Takes the top 20 results from vector search and re-scores them against the exact prompt with extreme accuracy. | Cross-Attention (Query and Document are processed together) | bge-reranker-v2-m3, Cohere Rerank | Filtering out bad search results before sending them to the LLM to save tokens. |
| Lexical Search (Sparse) | The traditional "keyword" search. Blazing fast, zero AI compute required. | BM25, TF-IDF (Mathematical frequency algorithms) | Elasticsearch, PostgreSQL Full-Text Search | Finding exact IDs, names, or specific error codes where semantic search fails. |

### low Latency Models
| Model Category | Core Capability & Behavior | Underlying Technique / Architecture | General Sample Examples | Best Use Case in Synapse |
| --- | --- | --- | --- | --- |
| Object Detection | Draws bounding boxes around objects in real-time video feeds at high frame rates (60+ FPS). | Convolutional Neural Networks (CNNs), YOLO architecture | YOLOv10, MobileNet SSD | Robot navigation, avoiding obstacles, detecting if the user is in the room. |
| Pose Estimation | Detects human joints (shoulders, knees, elbows) to map body movement mathematically. | Heatmap Regression, CNNs | MediaPipe, OpenPose, YOLO-Pose | Tracking the user's physical form. |
| Optical Character Recognition (OCR) | Extracts raw, unstructured text from images instantly. | CRNN (Convolutional Recurrent Neural Network) | PaddleOCR, Tesseract, Apple Vision Framework | Extracting text from Quick Capture photos without paying for expensive VLM tokens. |
| Speech-to-Text (ASR) | Converts raw audio waveforms into highly accurate text transcripts. | Encoder-Decoder Transformers | Whisper.cpp, Canary, Deepgram | Auto-transcribing Quick Capture voice memos instantly on local hardware. |
| Speaker Diarization | Identifies who is speaking in an audio file (Speaker A, Speaker B). | Clustering embeddings of audio segments | Pyannote.audio | Separating a recorded meeting into individual speaker notes before summarizing. |
| Text-to-Speech (TTS) | Synthesizes natural, human-sounding voice from text with emotional inflection. | VITS, Diffusion Models | Kokoro, ElevenLabs, Piper (Local), XTTS | Giving the Synix Agent its spoken voice for hands-free interactions and Synapse Lens. |
| Named Entity Recognition (NER) | Identifies specific categories of words (Dates, Names, Locations, Currency) in text. | Statistical NLP, Rule-based matching | spaCy, NLTK | Extracting "5 PM tomorrow" from a task input without needing an LLM. |
| Graph Algorithms | Analyzes the relationships and networks between data points. | Mathematical Graph Theory | PageRank, Louvain Community Detection | Finding the most "central" note in the Vault, or automatically clustering related tags. |
| Gradient Boosting (Tabular ML) | Highly accurate predictions based on structured spreadsheet data. | Decision Trees (XGBoost, Random Forest) | XGBoost, LightGBM | Predicting which folder a user will save a note into based on past metadata/habits. |
| Regular Expressions (Regex) | Hardcoded pattern matching. | Finite State Machines | Python re module | Detecting specific triggers like !important or /[]: to launch quick actions instantly. |

#### AI Features Map
| Module | AI Feature Name | Description | Tech Used |
| --- | --- | --- | --- |
| Quests | NLP Capture | Parses typed "Quick Add" inputs to automatically set task properties like deadlines and priority. | Regex + Named Entity Recognition (NER) |
| Quests | Proactive Planning | Suggests tasks to add to the "My Day" view based on upcoming deadlines and recent user activity. | Gradient Boosting (Tabular ML) / Rule-based |
| Quests | Action Item Extraction | Scans a notes page to find actionable items and presents a list of suggested tasks for creation. | Type 3: Lightweight / Structured LLM |
| Quests | Voice Management | Allows the Synix AI Agent to create, update, and manage tasks using voice commands. | Speech-to-Text (ASR) + Type 4: Heavyweight / Reasoning + Text-to-Speech (TTS) |
| Quests | Cheering Section | Gamified micro-messages on habit completion, powered by a local CPU embedding model with random fallback. | Embedding Models |
| Calendar / Chrono | NLP Event Creation | Allows users to create calendar events by typing natural language commands to the Synix AI Agent. | Type 4: Heavyweight / Reasoning |
| Calendar / Chrono | Proactive Task Scheduling | Scans high-priority Quests and proactively suggests booking time blocks in the Calendar or Sectograph to complete them. | Rule-based Heuristics |
| Calendar / Chrono | Conversational Schedule Management | Enables users to ask the AI about their schedule or instruct it to move specific meetings. | Type 2: Function-Calling SLMs / Type 3: Lightweight |
| Quick Capture | Image-to-Text (OCR) | Extracts text from captured images or photos , powered locally by PaddleOCR. | Optical Character Recognition (OCR) (PaddleOCR) |
| Quick Capture | "Smart Memo" Processing | Parses transcribed voice memos to automatically create tasks, calendar events, or notes based on the spoken intent. Uses Whisper.cpp for local transcription. | Speech-to-Text (ASR) + Type 3: Lightweight |
| Quick Capture | Text-to-Speech | Reads saved text content aloud using natural-sounding voices. | Text-to-Speech (TTS) |
| Vaults (Data Bank) | Conversational RAG | Reads, summarizes, and analyzes content across the Vaults to answer complex user questions. | Embedding Models + Re-Rankers + Type 4: Heavyweight / Type 3 |
| Vaults (Data Bank) | Trust Through Citation | Appends footnotes to AI answers with clickable links back to the specific source Pages or Canvases used. | Embedding Models + Re-Rankers + Type 4: Heavyweight / Type 4 |
| Vaults (Data Bank) | Writer's Assistant | Rephrases text, checks for clarity, and makes corrections on any given Page. | Type 3: Lightweight / Structured LLM |
| Vaults (Data Bank) | Fact Check | Verifies the accuracy of highlighted text by cross-referencing it against the user's notes or the broader web. | Embedding Models + Re-Rankers + Type 4: Heavyweight |
| Vaults (Data Bank) | Smart-Filing & Tagging | Reads the content of newly created Pages and proactively suggests the correct Folder and relevant Tags. | Embedding Models (KNN / ChromaDB) |
| Vaults (Data Bank) | Proactive Connection Surfacing | Scans the Vault while writing and displays a "Related Notes" panel with semantically similar Pages, even if they lack shared keywords. | Embedding Models (Dense) |
| Vaults (Data Bank) | AI-Suggested Milestones | Automatically detects significant text additions or changes to a Page/Canvas and suggests saving a "Named Milestone" for Version History. | Type 1: Ultra-Lightweight SLMs / Hashing |
| Vaults (Data Bank) | Proactive Action Item Detection | Scans a Page after editing (especially meeting notes) and presents suggested tasks for the user to approve with one click. | Type 3: Lightweight / Structured LLM |
| Vaults (Data Bank) | Automatic Context Linking | Suggests linking newly created calendar events to relevant notes found within the Vaults. | Embedding Models + Type 3: Lightweight |
| Synix Agent | Multi-Step Agency | Understands and executes chained, complex commands that span across multiple modules simultaneously. | Type 4: Heavyweight / Reasoning + LangGraph |
| Synix Agent | Connection Discovery | Analyzes notes to answer deep relational questions, such as identifying conflicts between different theories or papers. | Graph Algorithms + Type 4: Heavyweight |
| Synix Agent | "Welcome Back" Briefing | Presents a popup containing new insights, connections, or summaries found in local Vaults while the user was away from the app. | Type 3: Lightweight / Structured LLM (Batch API) |
| Synix Agent | Proactive Knowledge Curation | Constantly scans Vaults in the background to identify conflicting information, duplicates, or outdated notes, suggesting ways to clean the database. | Graph Algorithms + Embedding Models + Type 3: Lightweight |
| Synix Agent | The "Synix Digest" | Generates a scheduled weekly push notification summarizing the user's week based on their synced data. | Type 3: Lightweight (Summarization) |
| Open Cortex | "Test My LLMs" Benchmark | Runs a rapid, hidden gauntlet of prompts against connected models to score them on Schema Adherence, Latency, and Context Comprehension. | Instructor (JSON Schema validation) |
| Open Cortex | Smart Recommendations | Recommends specific workspace configurations (e.g., assigning specific tasks to specific models) based on the benchmark scorecard. | Rule-based Logic |
| Open Cortex | MCP Server Outbound Integration | Securely exposes internal Synapse tools to external third-party AI interfaces (like Claude Desktop). | Backend Routing (FastAPI / MCP Protocol) |
| Open Cortex | Dynamic Visual Indicators | Changes the UI icon state dynamically to signal whether the system is using local inference or a cloud API. | Frontend UI State Logic |
| Open Cortex | The Vault Consent Wall | Halts execution and displays a warning toast if a user attempts to use a Cloud API to analyze a private Local Vault. | Security Middleware / Route Interception |
| Infrastructure | Traditional NLP Fallback (spaCy) | Handles lightweight text parsing and intent recognition to save LLM tokens on simple operations. | Named Entity Recognition (NER) + Regex (spaCy) |
| Infrastructure | Guardrails Output Validation | Ensures AI outputs are safe, deterministic, and respect the "Exclude from AI" privacy toggles. | Guardrails Library / JSON Validation |

## 4. Frontend Client Architecture

* **Desktop App: Tauri + React**
Acts as the "Primary Command Center" with Full CRUD access. Tauri bundles the React UI with the local Python AI sidecar and SQLite database for a native, offline-first experience.

* **Mobile App: React Native**
Operates strictly as a "Thin Client" (online-only, reading/writing directly to the Cloud REST API). It provides full access to Quests, Calendar, and Quick Capture , but read-only access to Cloud Vaults.

## 5. Quality Assurance (QA)

* **Backend Testing: Pytest + FastAPI TestClient**
Ensures API stability, synchronization logic integrity, and database transaction safety.
* **AI Debugging: LangSmith**
Provides full observability and tracing into Synix's reasoning paths and multi-step agent executions.

## 6. Cloud Infrastructure & DevOps

* **Primary Hosting & Compute: Railway**
Platform-as-a-Service (PaaS) for deploying the FastAPI web service, Celery background workers, PostgreSQL database, and Redis instance in a unified environment.
* **CI/CD: GitHub Actions**
Automates testing pipelines and deployment triggers upon pushing to the main repository.
* **Containerization: Docker**
Packages the Python backend into standardized containers to ensure environmental parity between local development and production.
* **Cloud Security & Privacy:**
* All synced user data utilizes Encryption in Transit (HTTPS/TLS) and Encryption at Rest.

* Google OAuth2 for secure identity verification.

* **Row Level Security (RLS):** Configured at the database level to physically isolate user data, ensuring cross-account data breaches are structurally impossible.

## 7. Planning, Documentation & Development Environment

* **Planning & Architecture:** **FigJam** (Infinite canvas for brainstorming Quests logic and Synix workflows).
* **Project Management:** **GitHub Projects** (Integrated task tracking tied directly to code commits).
* **Code Base & Documentation:** **GitHub Repository** with a dedicated `/docs` folder or Wiki for maintaining the API contract and system architecture.
* **Development Setup:**
* **OS:** **Linux (Ubuntu)** for optimal Docker and NVIDIA CUDA performance, dual-booted with Windows for native `.exe` testing.
* **IDE:** **Google Anti-Gravity**, leveraging its agent-first "Mission Control" workflow.
* **AI Assistance:** **Gemini Pro** for verifiable "Vibe Coding", Deep Think reasoning, and rapid artifact generation.

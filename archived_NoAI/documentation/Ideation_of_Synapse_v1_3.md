# Project: Synapse
> From Scattered Notes to Connected Mind

Synapse is the intelligent workspace and sidekick designed to support you through every stage of your research thesis. It brings structure and clarity to your project, transforming a complex body of information into a cohesive and connected final work, with intelligence fabrics woven throughout the space.

Don't just write a thesis - chart the frontiers of the unknown.

# ::: In-Scope :::

# Feature: Quests
This scope defines the "Quests" module, which functions as the central, intelligent task management system for the entire Synapse ecosystem. This module is **cloud-synced** across all devices.

## 1. Core Principle: Tasks Live With Knowledge

The foundational concept of Quests is that tasks are not just separate items in a list. They are actionable items that live within the fabric of your notes and canvases.

## 2. Task Creation (Input Methods)

Users can create tasks in two primary ways:
* **Direct Entry:** A user can create a task directly inside the Quests module.
* **Contextual Capture (Smart Trigger):**
    * While in any `Page` or `canvas` (note) on the **Desktop App**, the user can type a trigger like `/[]: do research on this`.
    * This action automatically captures the task.
    * The app will then prompt the user for additional details (like deadline, collection, etc.).
    * Upon confirmation, the task is added to the central Quests list and synced.
    * Crucially, this task will retain a permanent, non-editable **"Link to Origin"**, allowing you to click it (on desktop) and instantly navigate back to the exact line in the note where it was created.

## 3. Anatomy of a Quest (Task Properties)

Each individual task will support the following fields:

* **Title**
* **Sub-tasks**
* **Deadline** (Due Date)
* **Reminder notifications**
* **Repeat option** (Recurring schedule)
* **Ability to switch to the current iteration** (for recurring tasks)
* **Priority dropdown**
* **Collaboration** (with multiple users)
* **File attachments** (Up to 10 MB)
* **Notes** (Markdown-enabled)
* **Link to Origin** (The link to the source note/canvas, if created via Smart Trigger)

## 4. Task Organization (Collections & Views)

The Quests module will be organized into two main categories:

**A. User-Created Collections (Custom Lists)**
* These are flexible lists you create for specific projects or areas (e.g., "Thesis Draft," "Home Reno").
* Each collection can have a **logo and a title**.

**B. Smart Lists (Default Views/Tabs)**
These are the main app views for managing your tasks:

* **My Day:** The focus list for today. It will show tasks due today and tasks you manually add to it.
* **Priority view:** A view of all tasks marked with high priority.
* **Assigned to me:** A view showing only tasks that other users have collaborated on and assigned to you.
* **Default Collection (Inbox):** This list holds all tasks that have been collected (e.g., via Smart Trigger) but are **not yet mapped to a specific collection**. This serves as the triaging area.

## 5. AI-Powered Enhancements

The Quests module will be enhanced with intelligence:

* **Natural Language Processing (NLP) Capture:** Use a "Quick Add" feature to type `Submit Q3 report by 5pm tomorrow !important`, and have the AI parse and set all properties automatically.
* **Proactive Planning:** The "My Day" view will feature the AI Assistant suggesting which tasks to add to your day based on deadlines and your recent activity.
* **Action Item Extraction:** An optional AI function to scan a notes page and present a list of suggested tasks to be created.
* **Habits Tracker:** A dedicated module for defining habits and tracking streaks.

## 6. Platform Availability

* **Desktop App:** **Full Access**
* **Web App:** **Full Access**
* **Mobile App:** **Full Access**
* **Watch App:** **Full Access** (View and manage Quests)
* **Synix (AI Agent):** **AI Access** (The AI can create, update, and manage tasks via voice command).

---

# Feature: Calendar View
This scope defines the `Calendar View` module, which functions as the foundational layer for your time management hub. This module is **cloud-synced** across all devices.

## 1. Core Principle: A Unified Command Center

The foundation of this feature is a **deep, two-way integration with Google Calendar**. It is not a separate calendar but a new, more intelligent interface for the calendar you already use.

## 2. Core Functionality (CRUD)

* **Full Event Sync:** Users can **create, edit, and manage** all Google Calendar events without leaving the Synapse app.
* **Two-Way Synchronization:** Changes made in Synapse are **instantly synchronized** with Google Calendar, and vice-versa.

## 3. Event Creation Methods

1.  **Direct Creation:** Users can create events using a standard UI (e.g., clicking a time slot, using a "New Event" button).
2.  **AI-Powered Natural Language Creation:** Users can quickly create events by typing commands into the `Synapse AI Agent`.
    * **Example:** "Schedule thesis defense review for Friday at 2 pm with Dr. Smith".

## 4. Interface & Views

* **Multiple Views:** Users can switch between familiar calendar layouts to see both immediate details and the bigger picture.
    * **Day View**
    * **Week View**
    * **Month View**

## 5. Notifications

* **Customizable Reminders:** Users can set and receive intelligent, customizable notifications for upcoming events to stay on track.

## 6. Integrations with other Synapse Modules

* **Quests Integration:** Ability to *optionally* display tasks from your `Quests` module that have a specific deadline directly on the calendar for a unified view of your schedule.
* **Data Bank Integration (Desktop-Only):** Ability to link calendar events to specific `Pages` or `Canvases` in your `Data Bank` for context (e.g., link the "Thesis Defense" event to your "Final Draft" page).
* **AI Agent Integration:** The `Synapse AI Agent` can "Control Your Chrono View". Users can ask, "What does my schedule look like tomorrow afternoon?" or "Move my 2pm meeting to 3pm."
* **Proactive Task Scheduling:** This connects Quests to your Calendar View. The AI will see high-priority tasks in your Quests list and proactively suggest booking time in your Calendar to complete them. Example: "Your Quest 'Submit first draft' is due in 3 days. Your calendar is 70% free tomorrow. Would you like me to book a 2-hour 'Deep Work' block to work on it?"

## 7. Platform Availability

* **Desktop App:** **Full Access** (View, create, edit, and manage events).
* **Web App:** **Full Access**.
* **Mobile App:** **Full Access** (View, create, edit, and manage events).
* **Watch App:** **Read-Only** (View upcoming events).
* **Synapse AI Agent:** **AI Access** (The AI can read, create, and modify calendar events via voice/text command).

---

# Feature: Quick Capture
This scope defines the `Quick Capture` module, which is your single, unified inbox for capturing all internal ideas and external content. This module is **cloud-synced** across all devices.

## 1. Core Principle: A Unified Inbox

The goal is to provide a single, frictionless "inbox" for all captured information, whether it's a fleeting thought or a 10-page article. It works offline-first, saving everything locally and syncing when reconnected.

## 2. Capture Methods & Content Types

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

**B. External Content (Clipping)**
* **Trigger:** The **Web Extension** in a browser, or the "Share" menu on mobile.
* **Inputs:**
    * Web pages
    * Articles
    * Videos
    * Text snippets
* **Core Feature:** Synapse will automatically strip away ads and clutter, providing a **clean, focused reading experience**.
* **AI Feature (Text-to-Speech):** The ability to listen to this saved text content with natural-sounding text-to-speech.

## 3. Smart Organization

All items, regardless of type, will land in the `Quick Capture` inbox and can be organized using:

* **Tags** (e.g., `RIT`, `To-Read`, `Thesis-Idea`, `Todo`)
* **Categories**
* **Color-coding**

## 4. Platform Availability

* **Desktop App:** **Full Access** (Global shortcut for internal content, and a full viewer for all saved content).
* **Mobile App:** **Full Access** (Primary on-the-go tool for all capture types, including sharing from other apps).
* **Web App:** **Read-Only Access** (View and manage your captured items).
* **Web Extension:** **Capture Only** (This is the primary tool for clipping external content).
* **Watch App:** No Access.

---

# Feature: Vaults
Vaults (The Data Bank). This scope defines the `Vaults`, which are the core containers for your unified knowledge base. This is the central "brain" of Synapse, designed to capture, organize, and connect all your work.

This module is **100% Local-Only** and does not sync to the cloud.

## 1. Core Principle: A Private, Local-Only Knowledge Base

Vaults are the primary containers for your work. They are **Local Vaults**: Private, offline-only folders available **only on the Desktop App** for maximum privacy.

## 2. Content Types (Entities)

Inside a Vault, users can create two main types of content:
1.  **Pages:** Notion-style dynamic pages. These are perfect for organized notes, project plans, and personal wikis, supporting rich text, databases, and nested content.
2.  **Canvases:** FigJam-style infinite canvases. These are ideal for mind-mapping, flowcharts, sketching, and visual brainstorming.

## 3. Organization & Structure

Users can organize their Pages and Canvases in three ways:
1.  **Folders:** Grouping related items into a traditional hierarchical structure.
2.  **Tags:** Adding tags to any Page or Canvas for easy categorization and retrieval.
3.  **Knowledge Graph:** An Obsidian-like visual graph that shows the connections *between* your Pages and Canvases.

---

## 4. Key Features of Vaults

These are the powerful features that make Vaults more than just folders.

* **Knowledge Graph Features:**
    * **Visual Node Intelligence:** Nodes on the graph can change size based on connections or word count and have automatic icons/colors.
    * **Meaningful Connections:** The ability to define the *type* of link between notes (e.g., "supports," "refutes," "is an example of").
    * **Temporal Analysis (Time Machine):** A timeline slider to see how your knowledge graph has evolved over time.
    * **Advanced Filtering & Pathfinding:** A query bar to filter the graph (e.g., show only notes with a 'Thesis' tag) and find the shortest path between two ideas.

* **Core System Features:**
    * **Version History:** A Git-like history for every Page and Canvas. This includes automatic snapshots, user-created "Named Milestones" with commit-like messages, and a "diff" view to see changes.
    * **Security & Privacy:** All data is stored locally on the user's machine.
    * **Offline First:** Full offline access is the default and only mode of operation.

## 5. AI & Module Integrations

This section defines how the `Vaults` module interoperates with the `Synapse AI Agent` and other modules to create an intelligent, automated workspace. **All these integrations function only on the Desktop App.**

### A. Synapse AI Agent Integration
This defines the AI's core abilities when interacting with `Vault` content.

* **RAG & Conversational Search:** The AI can read, summarize, and analyze all content within your Vaults to answer your questions.
* **Trust Through Citation:** Every AI answer is accompanied by footnotes with clickable links back to the source `Pages` or `Canvases` it used.
* **Writer's Assistant:** The AI can rephrase text, check clarity, and make corrections on any `Page`.
* **Fact Check:** An AI tool to verify the accuracy of highlighted text against your notes or the web.
* **Private Pages:** A toggle for sensitive notes (marked with a 🔒) that will "Exclude from AI" analysis.

### B. Vault-Native AI (Automated Organization)
These are proactive AI features that work in the background to manage your `Vaults` automatically.

* **Smart-Filing & Tagging:** When you create a new `Page` (especially from `Quick Capture`), the AI will read the content and proactively suggest a `Folder` and relevant `Tags`.
    * **Example:** "This note looks like it's about 'Neuroplasticity.' Should I file it in your 'Thesis/Chapter 2' folder?"
* **Proactive Connection Surfacing:** As you are *writing* a `Page`, the AI will have a "Related Notes" panel. It will automatically scan your entire `Vault` and surface links to other `Pages` that are semantically similar, even if they don't share keywords. This enhances the "Discover Hidden Connections" feature by making it proactive.
* **AI-Suggested Milestones:** The AI will automatically detect significant changes to a `Page` or `Canvas`.
    * **Example:** "You've added over 500 words to this `Page`. Would you like to save this as a 'Named Milestone'?" This automates the Version History feature.

### C. Quests Integration
This connects your knowledge directly to your actions.

* **Manual Task Creation:** Tasks created with the `/[]` trigger inside a `Page` will permanently link back to that `Page`, providing full context.
* **Proactive Action Item Detection:** After you finish editing a `Page` (especially one tagged "Meeting Notes"), the AI will scan the text and present a list of suggested tasks, which you can approve with a single click.

### D. Calendar Integration
This connects your knowledge directly to your time.

* **Manual Linking:** Calendar events can be manually linked to a `Page` or `Canvas` for context (e.g., linking "Team Meeting" to "Project X Plan").
* **Automatic Context Linking:** When you create a `Calendar` event, the AI will scan your `Vaults` for relevant notes and proactively suggest linking them.
    * **Example:** You create an event titled "Meeting with Dr. Smith." The AI will pop up: "Should I link this event to your `Page` 'Notes on Thesis Feedback'?"


## 6. Platform Availability

* **Desktop App:** **Full CRUD** (Create, Read, Update, Delete). This is the "Primary Command Center" and the **only** platform that can access `Vaults`.
* **Web App:** **No Access**.
* **Mobile App:** **No Access**.
* **Watch App / Web Extension:** No Access.
* **Synix (AI Agent):** The AI has full read/write access to the data in the Vaults *on desktop* to function.

---

# Feature: Widget
This scope defines the `Widget Button`, which is a quick-access utility hub located on the main `DashBoard`. Its purpose is to provide small, helpful tools that enhance focus and productivity without requiring the user to leave the Synapse workspace.

## 1. Core Principle: Quick-Access Utilities

The `Widget Button` is a single button on the main dashboard that, when clicked, opens a pop-up or fly-out panel containing small, modular "widgets".

## 2. Core Functionality

The `Widget Button` panel will house the following tools:

* **Spotify Integration:**
    * **Function:** Allows the user to control their Spotify music playback (play, pause, next/previous track) directly from the Synapse dashboard.
    * **View:** Displays the currently playing song, artist, and album art.
    * **Integration:** Requires a one-time authentication with the user's Spotify account.
* **Timer (Pomodoro):**
    * **Function:** A built-in focus timer to help users manage work and break intervals, based on the Pomodoro Technique.
    * **View:** Shows a customizable timer (e.g., 25:00) with controls for starting, stopping, pausing, and resetting.
    * **Settings:** Allows the user to set the duration for work ("focus") and break intervals.
    * **Integration (Potential):** Could integrate with `Quests` to allow a user to "Start a pomodoro session for this task."

## 3. Future Expansion

The modular design of this feature allows for easily adding other small widgets in the future, such as a calculator, a quick sticky note, or a weather widget.

## 4. Platform Availability

* **Desktop App:** **Full Access**. The `Widget Button` is part of the main `DashBoard`.
* **Web App:** **Full Access**. The `Widget Button` is part of the main `DashBoard`.
* **Mobile App:** No Access (Mobile operating systems have their own native widget systems).
* **Watch App:** No Access.
* **Web Extension:** No Access.
---

# Feature: Notifications
This scope defines the `Notifications` module, which is the centralized, **cloud-synced** system for delivering timely, relevant, and low-noise updates to the user from all parts of the Synapse ecosystem.

### 1. Core Principle: Relevant & Low-Noise Updates

The notification system is designed to deliver important updates without creating digital noise. It gives the user full control over what triggers an alert and how they receive it.

### 2. Notification Types

* **In-App Notifications:** A "bell" icon or notification center within the Desktop and Web apps that aggregates all alerts.
* **Push Notifications:** Alerts sent directly to the user's mobile device to deliver time-sensitive information.

### 3. Core Functionality

* **Notification Center:** An in-app view where users can see a history of all their notifications, mark them as read, or take action.
* **Automatic Categorization:** Notifications will be automatically grouped by type (e.g., "Calendar," "Quests," "Synix Insights") for easy management.
* **Notification Preferences:** A dedicated area in `Settings` where the user can take full control over their alerts. They can decide exactly which events trigger a notification and how they receive it (in-app, push, or off).

### 4. Key Integrations (Triggers)

This module doesn't create content; it *delivers* it from other modules.

* **`Synix` Integration (Primary):** This is the main purpose of the notification system.
    * **Proactive Insights:** `Synix` will use notifications to deliver its proactive advice.
    * **Scheduled Digests:** `Synix` will send its "Weekly Digest" as a scheduled push notification to the user's mobile app.
    * **"Welcome Back" Briefing:** `Synix` will use the in-app notification center to present its findings when the user re-visits the app.
* **`Calendar View`:** Sends customizable reminders for upcoming events.
* **`Quests` (Tasks):** Sends reminders for tasks that are due.
* **Collaboration:** Sends alerts when another user assigns you a task or shares a document.

### 5. Platform Availability

* **Desktop App:** **Full Access** (Receive and manage in-app notifications).
* **Web App:** **Full Access** (Receive and manage in-app notifications).
* **Mobile App:** **Full Access** (Receives all **Push Notifications**).
* **Watch App:** **Read-Only** (Mirrors the push notifications from the Mobile App).

---

# Feature: Settings
This scope defines the `Settings` module, which is the centralized hub for configuring your account, managing data, customizing the application, and controlling all integrations.

### 1. Core Principle: Full User Control

The Settings module provides a single, organized location for the user to manage every aspect of their Synapse experience, from appearance to data privacy and hardware connections.

### 2. Key Setting Categories

The Settings module will be organized into several key sections:

* **Account**
    * Manage your user profile.
    * Manage your Google Authentication connection.
    * **Option to log out**.
* **Appearance**
    * **Option to change the app's accent color**.
    * Toggle between Light, Dark, and System theme.
* **Notifications**
    * A dedicated panel for **Notification Preferences**.
    * Provides granular control to decide exactly which events (from `Quests`, `Calendar`, `Synix`, etc.) trigger an alert and how (in-app, push, or off).
* **Data, Sync & Privacy**
    * Manage cloud synchronization status (for `Quests`, `Calendar`, `Quick Capture`).
    * Manage "Local Vaults" (Desktop only; e.g., set file path, re-index for AI).
    * **Option to export all of your user data** (both cloud-synced and local).
    * Manage **Privacy Settings**, such as setting the default for the "Exclude from AI" 🔒 toggle on new notes.
* **Integrations**
    * Manage the two-way sync with **Google Calendar**.
    * Manage the connection to **Spotify** for the `Widget`.

### 3. Platform Availability

* **Desktop App:** **Full Access**.
* **Web App:** **Full Access**.
* **Mobile App:** **Partial Access**. Will include essential settings like Notifications, Account, and data sync, but will omit desktop-only settings like `Local Vaults` configuration.
* **Watch App / Web Extension:** No Access (These are configured *from* the other apps).

---

# Feature: Synix Agent
This scope defines **Synix**, the autonomous, conversational partner that functions as the central operating system for the entire Synapse ecosystem. It is designed to be the J.A.R.V.I.S. for your work, not only by executing commands but by proactively *traversing*, *digesting*, and *acting on* your knowledge.

It operates on a **Hybrid AI Model**:
* **Local AI (Desktop):** Has full access to local `Vaults` for deep RAG, analysis, and knowledge surfacing.
* **Cloud AI (All Platforms):** Has access to cloud-synced modules (`Quests`, `Calendar`, `Quick Capture`) to act as a convenience layer.

## 1. Core Principle: The Autonomous Conversational OS

Synix is not a chatbot. It is an **autonomous agent** with **agency**. It can understand complex, multi-step commands and execute them across all modules. It also runs scheduled, background tasks to manage and curate your knowledge on its own.

## 2. The Synix Interface

* **Dual Modality:** A dedicated interface to switch between **typing** and a hands-free **voice agent**.
* **Proactive Notifications:** Synix will push its digested insights to you via the (cloud-synced) **Notification** center, the "My Day" view, and **push notifications** to your mobile app at scheduled times.

---

## 3. Core Capabilities (The "Jarvis" Layer)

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

---

## 4. The Proactive Intelligence Layer

This is where Synix works for you, even when the app is closed.

### A. Real-Time Proactive Assistance (Instant Actions)
These are *instant* reactions to your actions.

* **"Smart Memo" Processing (Cloud-Enabled):** When you save a `Quick Capture` voice memo, Synix instantly parses the *intent* and automatically creates the relevant `Quests`, `Calendar` events, and `Vault` pages.
* **Automated Organization (Desktop-Only):** When you save a new `Page`, Synix *instantly* suggests the correct `Folder` and `Tags`.

### B. Automated Knowledge Digestion (Scheduled Actions)
This is the new, cutting-edge feature. Synix runs scheduled background tasks to "digest" your knowledge and provide high-level insights.

* **"Welcome Back" Briefing (Desktop-Only):** When you re-visit the app, Synix will greet you with a popup of insights it found in your local `Vaults` while you were away.
    * **Example:** "Welcome back. While you were gone, I analyzed your new notes and found a deep connection between 'Project X' and your 'Old Thesis Idea' from 6 months ago. They share the same core principle. Would you like me to link them?"
* **Proactive Knowledge Curation (Desktop-Only):** Synix will constantly scan your `Vaults` to find conflicting information, outdated notes, or duplicates and suggest ways to clean up your knowledge base.
* **The "Synix Digest" (Cloud-Enabled):** A scheduled push notification to your mobile app (e.g., every Sunday evening) that summarizes your week based on **synced data**.
    * **Example:** "Here's your weekly digest: You added 7 notes to `Quick Capture`, with your main theme being 'Market Analysis.' You completed 80% of your 'Deep Work' `Quests`."

---

## 5. Core Technology Principles

* **Trust Through Citation (Desktop-Only):** Every answer Synix provides is accompanied by footnotes with clickable links to your source notes.
* **Privacy & Control:** Synix will respect all "Exclude from AI" 🔒 toggles on `Pages`.

## 6. Platform Availability

* **Desktop, Web, & Mobile Apps:** **Full Access**. (The interface is available on all platforms, but local-only AI features are disabled when not on desktop).
* **Watch App:** **Voice Access** (For cloud-enabled features like `Quests` and `Calendar`).

---

# Feature: User Management & Synchronization
This scope defines the foundational backend service responsible for user identity, authentication, and the seamless synchronization of **specific, cloud-enabled** modules.

### 1. Core Principle: A Single, Secure, & Seamless Identity

The primary goal is to create a single, secure user account that makes your **actionable data** (`Quests`, `Calendar`, `Quick Capture`) available on all your devices, with an "offline-first" architecture to ensure the app is always functional.

### 2. Core Functionality

* **Authentication:**
    * **Primary Method:** **Google Authentication** will be the method for user sign-up and login.
    * **Session Management:** Securely manage user sessions across the Desktop, Web, and Mobile apps.
* **Synchronization Service:**
    * **Offline-First Architecture:** This is a core requirement. The Desktop and Mobile apps **must** save all changes locally first. The sync service runs in the background, seamlessly uploading and downloading changes when a connection is available.
    * **Real-time Cloud Sync:** A central cloud backend that ensures changes made on one device are reflected on all other devices near-instantly.
    * **End-to-End Encryption:** All synced user data is end-to-end encrypted in the cloud to ensure privacy.
* **Data & Vault Management:**
    * **Privacy by Design:** The sync service is **explicitly forbidden** from accessing, reading, or syncing the user's `Vaults`. `Vaults` are 100% local-only.
    * **Module Sync:** This service is responsible for syncing **only** the following shared modules: `Quests`, `Calendar View`, `Quick Capture`, and `Notifications`.
* **Collaboration & Sharing:**
    * **User Identity:** The system must be able to manage identities to support collaboration.
    * **Sharing:** The backend must support the logic for sharing cloud-synced items (like `Quests`) with other Synapse users.
    * **Permissions:** A basic permissions system (e.g., "owner," "editor," "viewer") is required to manage collaborative items.

### 3. Platform Availability

* **Desktop, Web, & Mobile Apps:** **Full Access**. These platforms manage the login/logout process and are the primary clients for the synchronization service.
* **Watch App & Web Extension:** **Dependent Authentication**. These will authenticate by linking to their parent app (Mobile App for Watch, Web App for Extension).

---

# Other Features
* Option to disable AI features in every module.
* Also option to disable AI features for specific vaults, pages, or collections.
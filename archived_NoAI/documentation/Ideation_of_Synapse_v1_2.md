# Project: Synapse

> From Scattered Notes to Connected Mind

Synapse is the intelligent workspace and sidekick designed to support you through every stage of your research thesis. It brings structure and clarity to your project, transforming a complex body of information into a cohesive and connected final work, with intelligence fabrics woven throughout the space.

Don't just write a thesis - chart the frontiers of the unknown.

# ::: In-Scope :::

# Feature: Quests

This scope defines the "Quests" module, which functions as the central, intelligent task management system for the entire Synapse ecosystem.

## 1. Core Principle: Tasks Live With Knowledge

The foundational concept of Quests is that tasks are not just separate items in a list. they are actionable items that live within the fabric of your notes and canvases.

## 2. Task Creation (Input Methods)

Users can create tasks in two primary ways:

- **Direct Entry:** A user can create a task directly inside the Quests module.
- **Contextual Capture (Smart Trigger):**
  - While in any `Page` or `canvas` (note), the user can type a trigger like `/[]: do research on this`.
  - This action automatically captures the task.
  - The app will then prompt the user for additional details (like deadline, collection, etc.).
  - Upon confirmation, the task is added to the central Quests list.
  - Crucially, this task will retain a permanent, non-editable **"Link to Origin"**, allowing you to click it and instantly navigate back to the exact line in the note where it was created.

## 3. Anatomy of a Quest (Task Properties)

Each individual task will support the following fields:

- **Title**
- **Sub-tasks**
- **Deadline** (Due Date)
- **Reminder notifications**
- **Repeat option** (Recurring schedule)
- **Ability to switch to the current iteration** (for recurring tasks)
- **Priority dropdown**
- **Collaboration** (with multiple users)
- **File attachments** (Up to 10 MB)
- **Notes** (Markdown-enabled)
- **Link to Origin** (The link to the source note/canvas, if created via Smart Trigger)

## 4. Task Organization (Collections & Views)

The Quests module will be organized into two main categories:

**A. User-Created Collections (Custom Lists)**

- These are flexible lists you create for specific projects or areas (e.g., "Thesis Draft," "Home Reno").
- Each collection can have a **logo and a title**.

**B. Smart Lists (Default Views/Tabs)**
These are the main app views for managing your tasks:

- **My Day:** The focus list for today. It will show tasks due today and tasks you manually add to it.
- **Priority view:** A view of all tasks marked with high priority.
- **Assigned to me:** A view showing only tasks that other users have collaborated on and assigned to you.
- **Default Collection (Inbox):** This list holds all tasks that have been collected (e.g., via Smart Trigger) but are **not yet mapped to a specific collection**. This serves as the triaging area.

## 5. AI-Powered Enhancements

The Quests module will be enhanced with intelligence:

- **Natural Language Processing (NLP) Capture:** Use a "Quick Add" feature to type `Submit Q3 report by 5pm tomorrow !important`, and have the AI parse and set all properties automatically.
- **Proactive Planning:** The "My Day" view will feature the AI Assistant suggesting which tasks to add to your day based on deadlines and your recent activity.
- **Action Item Extraction:** An optional AI function to scan a notes page and present a list of suggested tasks to be created.
- **Habits Tracker:** A dedicated module for defining habits and tracking streaks.
- **Cognitive Performance Insights:** This feature bridges the gap between your Health Stats and your actual productivity in Quests and Data Bank. Instead of just showing you your health data, the AI correlates it with your work output. It learns your unique patterns to provide actionable advice. Example: The AI notices that on days after your Health Stats show a "Sleep Score" below 60, you complete 50% fewer tasks from your "Deep Work" Quests collection.

## 6. Platform Availability

- **Desktop App:** **Full Access**
- **Web App:** **Full Access**.
- **Mobile App:** **Full Access**.
- **Watch App:** **Full Access** (View and manage Quests).
- **Synix (AI Agent Robotics):** **AI Access** (The AI can create, update, and manage tasks via voice command).

---

# Feature: Calendar View

Calendar View (Part of Chrono View). This scope defines the `Calendar View` module, which functions as the foundational layer for your time management hub, integrating deeply with your external calendars and internal Synapse modules.

---

## 1. Core Principle: A Unified Command Center

The foundation of this feature is a **deep, two-way integration with Google Calendar**. It is not a separate calendar but a new, more intelligent interface for the calendar you already use.

## 2. Core Functionality (CRUD)

- **Full Event Sync:** Users can **create, edit, and manage** all Google Calendar events without leaving the Synapse app.
- **Two-Way Synchronization:** Changes made in Synapse are **instantly synchronized** with Google Calendar, and vice-versa.

## 3. Event Creation Methods

1.  **Direct Creation:** Users can create events using a standard UI (e.g., clicking a time slot, using a "New Event" button).
2.  **AI-Powered Natural Language Creation:** Users can quickly create events by typing commands into the `Synapse AI Agent`.
    - **Example:** "Schedule thesis defense review for Friday at 2 pm with Dr. Smith".

## 4. Interface & Views

- **Multiple Views:** Users can switch between familiar calendar layouts to see both immediate details and the bigger picture.
  - **Day View**
  - **Week View**
  - **Month View**

## 5. Notifications

- **Customizable Reminders:** Users can set and receive intelligent, customizable notifications for upcoming events to stay on track.

## 6. Integrations with other Synapse Modules

- **Quests Integration:** Ability to _optionally_ display tasks from your `Quests` module that have a specific deadline directly on the calendar for a unified view of your schedule.
- **Data Bank Integration:** Ability to link calendar events to specific `Pages` or `Canvases` in your `Data Bank` for context (e.g., link the "Thesis Defense" event to your "Final Draft" page).
- **AI Agent Integration:** The `Synapse AI Agent` can "Control Your Chrono View". Users can ask, "What does my schedule look like tomorrow afternoon?" or "Move my 2pm meeting to 3pm."
  **Proactive Task Scheduling:** This connects Quests to your Calendar View. The AI will see high-priority tasks in your Quests list and proactively suggest booking time in your Calendar to complete them. Example: "Your Quest 'Submit first draft' is due in 3 days. Your calendar is 70% free tomorrow. Would you like me to book a 2-hour 'Deep Work' block to work on it?"

## 7. Platform Availability

- **Desktop App:** **Full Access** (View, create, edit, and manage events).
- **Web App:** **Full Access**.
- **Mobile App:** **Full Access** (View, create, edit, and manage events).
- **Watch App:** **Read-Only** (View upcoming events as part of "Chrono Views").
- **Synapse AI Agent (Robotics):** **AI Access** (The AI can read, create, and modify calendar events via voice/text command).

---

# Feature: Quick Capture

Quick Capture. This scope defines the `Quick Capture` module, which is your single, unified inbox for capturing all internal ideas and external content. It combines the functionality of Google Keep (for notes) and Pocket (for articles) into one streamlined feature.

---

## 1. Core Principle: A Unified Inbox

The goal is to provide a single, frictionless "inbox" for all captured information, whether it's a fleeting thought or a 10-page article. It works offline-first, saving everything locally and syncing when reconnected.

## 2. Capture Methods & Content Types

**A. Internal Content (Creating)**

- **Trigger:** Global shortcut on desktop, or the app on mobile.
- **Inputs:**
  - Text notes
  - Checklists
  - Voice memos (with auto-transcription)
  - Free-form sketches
  - Photos & File attachments
- **AI Feature:** **Image-to-Text (OCR)** for extracting text from captured images.
- **AI Feature:** **"Smart Memo" Processing** to auto-create tasks, calendar events, or notes from a single voice memo.

**B. External Content (Clipping)**

- **Trigger:** The **Web Extension** (for "Synapse Lens") in a browser, or the "Share" menu on mobile.
- **Inputs:**
  - Web pages
  - Articles
  - Videos
  - Text snippets
- **Core Feature:** Synapse will automatically strip away ads and clutter, providing a **clean, focused reading experience**.
- **AI Feature (Synapse Lens):** The ability to listen to this saved text content with natural-sounding text-to-speech.

## 3. Smart Organization

All items, regardless of type, will land in the `Quick Capture` inbox and can be organized using:

- **Tags:** As you suggested, you can create tags like `RIT`, `To-Read`, `Thesis-Idea`, `Todo`.
- **Categories**
- **Color-coding**

## 4. Platform Availability

- **Desktop App:** **Full Access** (Global shortcut for internal content, and a full viewer for all saved content).
- **Mobile App:** **Full Access** (Primary on-the-go tool for all capture types, including sharing from other apps).
- **Web App:** **Read-Only Access** (View and manage your captured items).
- **Web Extension:** **Capture Only** (This is the primary tool for clipping external content).
- **Watch App:** No Access.
- **Robotics:** **Partial Access** (For voice memo capture).

---

# Feature: Vaults

Vaults (The Data Bank). This scope defines the `Vaults`, which are the core containers for your unified knowledge base. This is the central "brain" of Synapse, designed to capture, organize, and connect all your work, from simple notes to complex visual mind-maps.

---

## 1. Core Principle: A Hybrid Knowledge Base

Vaults are the primary containers for your work, available in two types:

- **Cloud Vaults:** Cloud-synced folders available on all platforms.
- **Local Vaults:** Private, offline-only folders available **only on the Desktop App** for maximum privacy.

## 2. Content Types (Entities)

Inside a Vault, users can create two main types of content:

1.  **Pages:** Notion-style dynamic pages. These are perfect for organized notes, project plans, and personal wikis, supporting rich text, databases, and nested content.
2.  **Canvases:** FigJam-style infinite canvases. These are ideal for mind-mapping, flowcharts, sketching, and visual brainstorming.

## 3. Organization & Structure

Users can organize their Pages and Canvases in three ways:

1.  **Folders:** Grouping related items into a traditional hierarchical structure.
2.  **Tags:** Adding tags to any Page or Canvas for easy categorization and retrieval.
3.  **Knowledge Graph:** An Obsidian-like visual graph that shows the connections _between_ your Pages and Canvases.

---

## 4. Key Features of Vaults

These are the powerful features that make Vaults more than just folders.

- **Knowledge Graph Features:**
  - **Visual Node Intelligence:** Nodes on the graph can change size based on connections or word count and have automatic icons/colors.
  - **Meaningful Connections:** The ability to define the _type_ of link between notes (e.g., "supports," "refutes," "is an example of").
  - **Temporal Analysis (Time Machine):** A timeline slider to see how your knowledge graph has evolved over time.
  - **Advanced Filtering & Pathfinding:** A query bar to filter the graph (e.g., show only notes with a 'Thesis' tag) and find the shortest path between two ideas.

- **Core System Features:**
  - **Version History:** A Git-like history for every Page and Canvas. This includes automatic snapshots, user-created "Named Milestones" with commit-like messages, and a "diff" view to see changes.
  - **Security & Privacy:** End-to-end encryption is standard for all data.
  - **Offline First:** Full offline access is built-in. All changes are saved locally and synced seamlessly when you're back online.

## 5. AI & Module Integrations

This section defines how the `Vaults` module interoperates with the `Synapse AI Agent` and other modules to create an intelligent, automated workspace.

### A. Synapse AI Agent Integration

This defines the AI's core abilities when interacting with `Vault` content.

- **RAG & Conversational Search:** The AI can read, summarize, and analyze all content within your Vaults to answer your questions.
- **Trust Through Citation:** Every AI answer is accompanied by footnotes with clickable links back to the source `Pages` or `Canvases` it used.
- **Writer's Assistant:** The AI can rephrase text, check clarity, and make corrections on any `Page`.
- **Fact Check:** An AI tool to verify the accuracy of highlighted text against your notes or the web.
- **Private Pages:** A toggle for sensitive notes (marked with a 🔒) that will "Exclude from AI" analysis.

### B. Vault-Native AI (Automated Organization)

These are proactive AI features that work in the background to manage your `Vaults` automatically.

- **Smart-Filing & Tagging:** When you create a new `Page` (especially from `Quick Capture`), the AI will read the content and proactively suggest a `Folder` and relevant `Tags`.
  - **Example:** "This note looks like it's about 'Neuroplasticity.' Should I file it in your 'Thesis/Chapter 2' folder?"
- **Proactive Connection Surfacing:** As you are _writing_ a `Page`, the AI will have a "Related Notes" panel. It will automatically scan your entire `Vault` and surface links to other `Pages` that are semantically similar, even if they don't share keywords. This enhances the "Discover Hidden Connections" feature by making it proactive.
- **AI-Suggested Milestones:** The AI will automatically detect significant changes to a `Page` or `Canvas`.
  - **Example:** "You've added over 500 words to this `Page`. Would you like to save this as a 'Named Milestone'?" This automates the Version History feature.

### C. Quests Integration

This connects your knowledge directly to your actions.

- **Manual Task Creation:** Tasks created with the `/[]` trigger inside a `Page` will permanently link back to that `Page`, providing full context.
- **Proactive Action Item Detection:** After you finish editing a `Page` (especially one tagged "Meeting Notes"), the AI will scan the text and present a list of suggested tasks, which you can approve with a single click.

### D. Calendar Integration

This connects your knowledge directly to your time.

- **Manual Linking:** Calendar events can be manually linked to a `Page` or `Canvas` for context (e.g., linking "Team Meeting" to "Project X Plan").
- **Automatic Context Linking:** When you create a `Calendar` event, the AI will scan your `Vaults` for relevant notes and proactively suggest linking them.
  - **Example:** You create an event titled "Meeting with Dr. Smith." The AI will pop up: "Should I link this event to your `Page` 'Notes on Thesis Feedback'?"

## 6. Platform Availability

- **Desktop App:** **Full CRUD** (Create, Read, Update, Delete). This is the "Primary Command Center" and the **only** platform that can create or access private "Local Vaults".
- **Web App:** **Full CRUD** for all "Cloud Vaults".
- **Mobile App:** **Read-Only Access** for "Cloud Vaults".
- **Watch App / Web Extension:** No Access.
- **Robotics / AI Agent:** The AI has full read/write access to the data in the Vaults to function.

---

# Feature: Widget

Widget Button. This scope defines the `Widget Button`, which is a quick-access utility hub located on the main `DashBoard`. Its purpose is to provide small, helpful tools that enhance focus and productivity without requiring the user to leave the Synapse workspace.

---

## 1. Core Principle: Quick-Access Utilities

The `Widget Button` is a single button on the main dashboard that, when clicked, opens a pop-up or fly-out panel containing small, modular "widgets."

## 2. Core Functionality

The `Widget Button` panel will house the following tools:

- **Spotify Integration:**
  - **Function:** Allows the user to control their Spotify music playback (play, pause, next/previous track) directly from the Synapse dashboard.
  - **View:** Displays the currently playing song, artist, and album art.
  - **Integration:** Requires a one-time authentication with the user's Spotify account.
- **Timer (Pomodoro):**
  - **Function:** A built-in focus timer to help users manage work and break intervals, based on the Pomodoro Technique.
  - **View:** Shows a customizable timer (e.g., 25:00) with controls for starting, stopping, pausing, and resetting.
  - **Settings:** Allows the user to set the duration for work ("focus") and break intervals.
  - **Integration (Potential):** Could integrate with `Quests` to allow a user to "Start a pomodoro session for this task."

## 3. Future Expansion

The modular design of this feature allows for easily adding other small widgets in the future, such as a calculator, a quick sticky note, or a weather widget.

## 4. Platform Availability

- **Desktop App:** **Full Access**. The `Widget Button` is part of the main `DashBoard`.
- **Web App:** **Full Access**. The `Widget Button` is part of the main `DashBoard`.
- **Mobile App:** No Access (Mobile operating systems have their own native widget systems).
- **Watch App:** No Access.
- **Web Extension:** No Access.
- **Robotics:** No Access.

---

# Feature: Notifications

Notifications. This scope defines the `Notifications` module, which is the centralized system for delivering timely, relevant, and low-noise updates to the user from all parts of the Synapse ecosystem.

---

### 1. Core Principle: Relevant & Low-Noise Updates

The notification system is designed to deliver important updates without creating digital noise. It gives the user full control over what triggers an alert and how they receive it.

### 2. Notification Types

- **In-App Notifications:** A "bell" icon or notification center within the Desktop and Web apps that aggregates all alerts.
- **Push Notifications:** Alerts sent directly to the user's mobile device to deliver time-sensitive information.

### 3. Core Functionality

- **Notification Center:** An in-app view where users can see a history of all their notifications, mark them as read, or take action.
- **Automatic Categorization:** Notifications will be automatically grouped by type (e.g., "Calendar," "Quests," "Synix Insights") for easy management.
- **Notification Preferences:** A dedicated area in `Settings` where the user can take full control over their alerts. They can decide exactly which events trigger a notification and how they receive it (in-app, push, or off).

### 4. Key Integrations (Triggers)

This module doesn't create content; it _delivers_ it from other modules.

- **`Synix` Integration (Primary):** This is the main purpose of the notification system.
  - **Proactive Insights:** `Synix` will use notifications to deliver its proactive advice (e.g., "Your sleep score is low, I suggest moving your 9 AM 'Deep Work' block").
  - **Scheduled Digests:** `Synix` will send its "Weekly Digest" as a scheduled push notification to the user's mobile app.
  - **"Welcome Back" Briefing:** `Synix` will use the in-app notification center to present its findings when the user re-visits the app.
- **`Chrono View` (Calendar):** Sends customizable reminders for upcoming events.
- **`Quests` (Tasks):** Sends reminders for tasks that are due.
- **`Routines` (Automation):** Sends notifications to alert the user of a routine's success, failure, or need for input.
- **`Health Stats`:** Can send alerts for meeting (or failing to meet) daily goals.
- **Collaboration:** Sends alerts when another user assigns you a task or shares a document.

### 5. Platform Availability

- **Desktop App:** **Full Access** (Receive and manage in-app notifications).
- **Web App:** **Full Access** (Receive and manage in-app notifications).
- **Mobile App:** **Full Access** (Receives all **Push Notifications**).
- **Watch App:** **Read-Only** (Mirrors the push notifications from the Mobile App).
- **Robotics:** **Partial Access** (Can provide voice-based alerts for critical notifications).

---

# Feature: Settings

Settings. This scope defines the `Settings` module, which is the centralized hub for configuring your account, managing data, customizing the application, and controlling all integrations.

---

### 1. Core Principle: Full User Control

The Settings module provides a single, organized location for the user to manage every aspect of their Synapse experience, from appearance to data privacy and hardware connections.

### 2. Key Setting Categories

The Settings module will be organized into several key sections:

- **Account**
  - Manage your user profile.
  - Manage your Google Authentication connection.
  - **Option to log out**.
- **Appearance**
  - **Option to change the app's accent color**.
  - Toggle between Light, Dark, and System theme.
- **Notifications**
  - A dedicated panel for **Notification Preferences**.
  - Provides granular control to decide exactly which events (from `Quests`, `Calendar`, `Synix`, etc.) trigger an alert and how (in-app, push, or off).
- **Data, Sync & Privacy**
  - Manage cloud synchronization status.
  - Manage "Local Vaults" (Desktop only).
  - **Option to export all of your user data**.
  - Manage **Privacy Settings**, such as setting the default for the "Exclude from AI" 🔒 toggle on new notes.
- **Integrations & Hardware**
  - Manage the two-way sync with **Google Calendar**.
  - Manage the connection to **Spotify** for the `Widget`.
  - Manage connections to **Health Stats** wearables and apps.
  - Manage the API connection and configuration for the **Robotics** module.
  - Manage the connection to the **Routines** executor server.

### 3. Platform Availability

- **Desktop App:** **Full Access**.
- **Web App:** **Full Access**.
- **Mobile App:** **Partial Access**. Will include essential settings like Notifications, Account, and data sync, but may omit desktop-only settings like `Routines` server configuration.
- **Watch App / Web Extension / Robotics:** No Access (These are configured _from_ the other apps).

---

# Feature: Synix Agent

Synix (Synapse AI Agent). This scope defines **Synix**, the autonomous, conversational partner that functions as the central operating system for the entire Synapse ecosystem. It is designed to be the J.A.R.V.I.S. for your work, not only by executing commands but by proactively _traversing_, _digesting_, and _acting on_ your knowledge.

---

## 1. Core Principle: The Autonomous Conversational OS

Synix is not a chatbot. It is an **autonomous agent** with **agency**. It can understand complex, multi-step commands and execute them across all modules. It also runs scheduled, background tasks to manage and curate your knowledge on its own.

## 2. The Synix Interface

- **Dual Modality:** A dedicated interface to switch between **typing** and a hands-free **voice agent**.
- **Proactive Notifications:** Synix will push its digested insights to you via the **Notification** center, the "My Day" view, and **push notifications** to your mobile app at scheduled times.

---

## 3. Core Capabilities (The "Jarvis" Layer)

This is how Synix "traverses" the app to "do what you say".

- **Multi-Step Agency:** Synix can understand and execute complex, chained commands that span multiple modules.
  - **Example:** "Synix, find my notes from the last 3 days tagged 'Thesis,' summarize them, create a new `Quest` to 'Write first draft' due next Monday, and book a 2-hour 'Deep Work' block on my `Calendar` for tomorrow afternoon."
- **Data Bank (`Vaults`) Control:**
  - **Writer's Assistant & Fact Check:** Rephrase, correct, or verify any text on a `Page`.
  - **Conversational RAG:** Answer complex questions by reading, analyzing, and summarizing content from your `Vaults`.
  - **Connection Discovery:** Answer questions like, "What are the main conflicts between my note on 'Theory A' and my saved 'Paper B'?".
- **`Quests` (Tasks) Control:**
  - **NLP Capture:** "Create a high-priority Quest to 'Submit the first draft' for next Monday and remind me on Sunday evening".
- **`Chrono View` (Calendar) Control:**
  - **NLP Management:** "Schedule 'Thesis Defense Review' for Friday at 2 pm with Dr. Smith".
- **`Routines` (Automation) Control:**
  - **Natural Language Routine Creation:** "Synix, build a routine that runs every Friday on my server, finds all pages tagged 'Weekly', and runs my 'Report.py' script on them."

---

## 4. The Proactive Intelligence Layer

This is where Synix works for you, even when the app is closed.

### A. Real-Time Proactive Assistance (Instant Actions)

These are _instant_ reactions to your actions.

- **"Smart Memo" Processing:** When you save a `Quick Capture` voice memo, Synix instantly parses the _intent_ and automatically creates the relevant `Quests`, `Calendar` events, and `Vault` pages.
- **Cognitive Performance Insights:** When you complete a workout in `Health Stats`, Synix _immediately_ suggests post-workout nutrition and hydration.
- **Automated Organization:** When you save a new `Page`, Synix _instantly_ suggests the correct `Folder` and `Tags`.

### B. Automated Knowledge Digestion (Scheduled Actions)

This is the new, cutting-edge feature. Synix runs scheduled background tasks to "digest" your knowledge and provide high-level insights.

- **"Welcome Back" Briefing:** When you re-visit the app, Synix will greet you with a popup of insights it found while you were away.
  - **Example:** "Welcome back. While you were gone, I analyzed your new notes and found a deep connection between 'Project X' and your 'Old Thesis Idea' from 6 months ago. They share the same core principle. Would you like me to link them?"
- **Proactive Knowledge Curation:** Synix will constantly scan your `Vaults` to find conflicting information, outdated notes, or duplicates and suggest ways to clean up your knowledge base.
- **The "Synix Digest" (Weekly Report):** A scheduled push notification to your mobile app (e.g., every Sunday evening) that summarizes your week.
  - **Example:** "Here's your weekly digest: You added 7 notes, with your main theme being 'Market Analysis.' You completed 80% of your 'Deep Work' tasks. However, your `Health Stats` show your average sleep score was 20% lower, which may impact your focus next week."

---

## 5. Core Technology Principles

- **Trust Through Citation:** Every answer Synix provides is accompanied by footnotes with clickable links to your source notes.
- **Privacy & Control:** Synix will respect all "Exclude from AI" 🔒 toggles on `Pages`.

## 6. Platform Availability

- **Desktop, Web, & Mobile Apps:** **Full Access**.
- **Watch App:** **Voice Access** (Primary interaction on the watch).
- **Robotics:** **Primary Interface**. Synix is the "brain" of the robot.

---

# Feature: User Management & Synchronization

User Management & Synchronization. This scope defines the foundational backend service responsible for user identity, authentication, and the seamless synchronization of data across all platforms in the Synapse ecosystem.

---

### 1. Core Principle: A Single, Secure, & Seamless Identity

The primary goal is to create a single, secure user account that makes all your data available on all your devices, with an "offline-first" architecture to ensure the app is always functional.

### 2. Core Functionality

- **Authentication:**
  - **Primary Method:** **Google Authentication** will be the method for user sign-up and login.
  - **Session Management:** Securely manage user sessions across the Desktop, Web, and Mobile apps.
- **Synchronization Service:**
  - **Offline-First Architecture:** This is a core requirement. The Desktop and Mobile apps **must** save all changes locally first. The sync service runs in the background, seamlessly uploading and downloading changes when a connection is available.
  - **Real-time Cloud Sync:** A central cloud backend that ensures changes made on one device are reflected on all other devices near-instantly.
  - **End-to-End Encryption:** All user data is end-to-end encrypted in the cloud to ensure privacy.
- **Data & Vault Management:**
  - **Cloud Vaults:** The sync service is responsible for syncing all "Cloud Vaults" and their contents (`Pages`, `Canvases`).
  - **Local Vaults:** The sync service must identify and **explicitly ignore** "Local Vaults," which are private, offline-only, and accessible only on the Desktop App.
  - **Module Sync:** This service is also responsible for syncing all other shared modules, including `Quests`, `Chrono View`, `Health Stats`, `Quick Capture`, and `Settings`.
- **Collaboration & Sharing:**
  - **User Identity:** The system must be able to manage identities to support collaboration.
  - **Sharing:** The backend must support the logic for sharing items (like `Quests` or `Pages`) with other Synapse users.
  - **Permissions:** A basic permissions system (e.g., "owner," "editor," "viewer") is required to manage collaborative items.

### 3. Platform Availability

- **Desktop, Web, & Mobile Apps:** **Full Access**. These platforms manage the login/logout process and are the primary clients for the synchronization service.
- **Watch App & Web Extension:** **Dependent Authentication**. These will authenticate by linking to their parent app (Mobile App for Watch, Web App for Extension).
- **Server (Routines) & Robotics:** **API Authentication**. These systems will authenticate to the user's account via secure API keys or tokens generated from the `Settings` module.

---

# Other Features

- Option to disable AI features in every module.
- also option to disable AI features for specific vaults, pages, or collections.
- It also takes food habits and preferences into account while suggesting any productivity plans.

# ::: De-Scoped :::

# Feature: Routines

Routines (Workflow Automation). This scope defines the `Routines` module, which functions as an integrated automation platform similar to N8N. It allows users to visually build and schedule complex workflows that are executed on a dedicated, 24/7 automation server.

---

## 1. Core Principle: Visual, Server-Based Automation

The `Routines` module is a visual, no-code/low-code editor. Users create "Routines" (workflows) by dragging and dropping "Blocks" (nodes) onto a canvas. These Routines are then saved and sent to your dedicated server laptop for execution, allowing your main laptop to be closed without interrupting the automation.

## 2. Core Architecture: Creator & Executor

- **Creator (Synapse App):** The interface within your Desktop and Web App where you build, manage, and schedule your Routines.
- **Executor (Server Laptop):** Your dedicated low-configuration laptop. It runs a service that "listens" for new or scheduled jobs from your Synapse App, executes them, and reports back the logs.

## 3. Executor (Server Laptop) Requirements

To support `PyAutoGUI`, this server must be configured as we discussed:

- It must run a full **Ubuntu Desktop** environment.
- The lid-close action must be set to `ignore`.
- It must run a **persistent virtual GUI session** (e.g., TigerVNC). This is the session that `PyAutoGUI` will connect to and control.

## 4. Core Components of a Routine

- **Routines Editor:** A dedicated canvas where users visually build their automations.
- **Triggers:** The event that starts a Routine.
  - **Manual:** A "Run" button inside the Synapse App.
  - **Schedule:** Run at a specific time or on a recurring basis (e.g., "Every day at 9 AM").
  - **Webhook:** Triggered by an external web request.
- **Blocks (Nodes):** The individual actions the Routine can perform.

## 5. Key Block (Node) Types

- **Synapse Blocks:** Nodes that interact with the Synapse ecosystem (e.g., `Create Page`, `Add Task`).
- **Logic Blocks:** `If/Else`, `Switch`, `Merge`.
- **External Blocks:** `API Request`, `Webhook`.
- **Custom Scripting Blocks (Executed on Server):**
  - **Python Script:** A block for running headless Python scripts (e.g., for data processing, API calls).
  - **Python AutoGUI:** A block for running `PyAutoGUI` scripts. When this block runs, the server will execute it _inside its persistent VNC session_, allowing it to control the GUI of applications on the server.
  - **Headless Browser (Selenium/Playwright):** Blocks for running more robust, headless web automation.

## 6. AI-Powered Enhancements

- **Natural Language Routine Creation:** A user could type, "Every morning, open the news website on the server, find the top 3 headlines, and create a new page in my 'Daily Briefing' folder with them." The AI would then build the visual workflow for the user.

## 7. Platform Availability

- **Desktop App:** **Full Access (Creator)**. Build, manage, schedule, and monitor all Routines.
- **Web App:** **Full Access (Creator)**. Build, manage, schedule, and monitor all Routines.
- **Dedicated Server Laptop:** **(Executor Host)**. This machine does not run the Synapse UI, only the "executor" service that runs the automations.
- **Mobile App:** View the status and execute of your Routines and check their run logs.
- **Watch App:** View the status and execute of your Routines and check their run logs.
- **Web Extension:** View the status and execute of your Routines and check their run logs.
- **Robotics:** View the status and execute of your Routines and check their run logs.

---

# Feature: Robotics

Robotics. This scope defines the `Robotics` module, a "Future Expansion" project [cite: Ideation of Synapse v2.md] to build a physical, mobile hardware companion for the Synapse ecosystem.

---

## 1. Core Principle: The Physical Embodiment of `Synix`

The robot is a mobile, personal-assistant that functions as the physical body for `Synix`. It combines autonomous navigation, advanced sensor integration, and `Synix's` AI brain into a single companion [cite: Ideation of Synapse v2.md].

## 2. Hardware Concept

- **Form Factor:** A mobile, rolling robot with a structure "similar to BB-8" [cite: user].
- **Autonomous Navigation:** The robot will be capable of **autonomous room-to-room movement** [cite: user]. This implies the use of a **SLAM (Simultaneous Localization and Mapping)** algorithm for spatial awareness.
- **Mobility Triggers:** Movement can be initiated by:
  - **User Command:** (e.g., "Synix, come to the living room").
  - **IoT Inputs:** (e.g., A sensor detects you've entered the kitchen, and the robot follows) [cite: user].
  - **Specific Needs:** (e.g., A `Calendar` event "Start Workout" triggers the robot to move to your gym area) [cite: user].

## 3. Key Integrations with Synapse

- **`Synix` Integration (The Brain):** This is the robot's "mind." All voice commands, navigation logic, and decisions are processed by `Synix` [cite: Ideation of Synapse v2.md].
- **`Health Stats` Integration (The "Smart" Sensor):** This is the robot's killer feature.
  - It uses its **integrated camera vision** and an **on-board pose estimation model** (a CV task) to actively monitor calisthenics (push-ups, squats) [cite: Ideation of Synapse v2.md, user].
  - It will **autonomously adjust its movement and position** to maintain the correct viewing angle of the user, ensuring accurate form tracking and performance analytics [cite: user].
- **`Routines` Integration:** The robot can act as a physical trigger or executor for `Routines` (e.g., "When robot sees me in the kitchen in the morning, trigger my 'Morning Briefing' routine").

## 4. The Synapse `Robotics` API

The Synapse _software_ (what you and Divya build) is an **API** that your physical robot hardware (e.g., a Raspberry Pi/Jetson Nano-based device) will connect to. This API will:

- Send commands from `Synix` _to_ the robot (e.g., `moveTo(room: "kitchen")`, `trackUser()`).
- Receive sensor data _from_ the robot (e.g., `videoStream`, `poseData`, `batteryLevel`).

## 5. Platform Availability

- **Hardware Robot:** Functions as a primary, physical **Interface** for `Synix` and a **Data Source** for `Health Stats` [cite: Ideation of Synapse v2.md].
- **Desktop/Web/Mobile Apps:** Used to _configure_ the robot, set its home base, and connect it to the `Synix` API.

---

# Feature: Sectograph

scope Definition: Sectograph (Part of Chrono View). This scope defines the `Sectograph` module, which is the primary visual planner for your `Chrono View`. It transforms your schedule into an intuitive, at-a-glance clock face, helping you _see_ your time and how you allocate your focus.

---

## 1. Core Principle: Visualizing Your Day

The Sectograph is a 12 or 24-hour visual planner that displays your day as a clock face or pie chart. It is not a separate calendar; it is a _visual projection_ of the events from your `Calendar View` and other Synapse modules onto this clock interface.

## 2. Core Functionality

- **Event Visualization:** All events from your `Calendar View` (which syncs with Google Calendar) are automatically displayed as colored arcs or sectors on the clock dial.
- **At-a-Glance Tracking:** The view clearly shows the start and end times of events, the duration of each event, and the idle time in between. It helps you intuitively understand what's next and how much time is left in your current task.
- **Custom Views:** The user can toggle between a 12-hour and a 24-hour display.

## 3. Event Creation (Time Blocking)

In addition to _displaying_ calendar events, the Sectograph is your primary tool for **personal time blocking**.

- **Direct Creation:** Users can create personal time blocks directly in the Sectograph for activities like "Deep Work," "Reading," or "Exercise".
- **No Calendar Clutter:** These personal blocks are saved _within Synapse_ and displayed on the Sectograph, but they will **not** be synced back to Google Calendar. This allows you to plan your focus time without cluttering your formal calendar.

## 4. Integrations with other Synapse Modules

- **Calendar View:** This is the _source_ for all calendar events. The Sectograph reads directly from the `Calendar View`.
- **Quests Integration:** The AI will proactively suggest time blocks based on your `Quests`.
  - **Example:** "Your `Quest` 'Submit first draft' is due in 3 days. Your Sectograph shows 4 hours of free time tomorrow morning. **Would you like to block 2 hours for 'Deep Work'?"**
- **Health Stats (Cognitive Performance):** The AI will use `Health Stats` data to suggest _when_ to place your time blocks.
  - **Example:** "Your `Health Stats` show you are most focused between 9 AM and 11 AM. **Would you like to move your 'Thesis Writing' block to this peak performance window?**"

## 5. Platform Availability

- **Desktop App:** **Full Access** (View and create Sectograph time blocks).
- **Web App:** **Full Access**.
- **Mobile App:** **Full Access** (View and manage "Chrono Views").
- **Watch App:** **Primary Interface**. This is the core of the watch app experience.
  - **Watch Face:** A dedicated "Watch Face with Sectograph Integration" provides a constant, at-a-glance view of your day.
  - **Tile/View:** A dedicated tile/app view for "Chrono Views".

---

# Feature: Synapse Lens

Synapse Lens (Desktop Screen Reader). This scope defines the `Synapse Lens` desktop module. This is a system-wide utility, inspired by Speechify, that turns any text _on your screen_ into audio. It functions as a powerful accessibility and multitasking tool.

---

## 1. Core Principle: Read Anything, Anywhere

The goal is to allow the user to listen to any text visible in any application, not just content saved within Synapse. This is for real-time consumption, such as proofreading an email, listening to a PDF, or consuming a website article without saving it.

## 2. Core Functionality

- **Global Shortcut:** A global hotkey will activate a screen-snipping tool. The user can then select any region of their screen.
- **Instant Text-to-Speech:** `Synapse Lens` will immediately begin reading the text within that selected region in a clear, natural-sounding voice.
- **Follow-Along Highlighting:** As the words are read aloud, they will be highlighted on the screen, making it easy to follow along and improve comprehension.
- **Playback Controls:** The user will have a simple floating widget to play/pause, adjust playback speed (speed up or slow down), and change voices.

## 3. AI-Powered Enhancements

- **Advanced OCR from Images:** The core AI feature is a powerful Optical Character Recognition (OCR) engine. This allows `Synapse Lens` to accurately extract and read text from any image, including screenshots, diagrams, scanned documents, or text inside a video.

## 4. Platform Availability

- **Desktop App:** **Full Access**. This is a **desktop-only** feature that runs in the background. The core functionality is the global shortcut.
- **Web App:** No Access.
- **Mobile App:** No Access (Mobile operating systems have their own built-in screen readers).
- **Watch App:** No Access.
- **Web Extension:** **Partial Access**. As we defined in the `Quick Capture` scope, the extension's role is "capturing" and "listening" _to the captured content_. The desktop version _reads live screen content_.
- **Robotics:** No Access.

---

# Feature: Health Stats

Health Stats. This scope defines the `Health Stats` module, which functions as a centralized dashboard for your physical wellness data. Its primary purpose is to provide insights that help you maintain peak cognitive performance and avoid burnout by connecting your physical health to your productivity.

---

## 1. Core Principle: A Healthy Body Fuels a Sharp Mind

The `Health Stats` dashboard is not just for tracking metrics; it's an analytics tool. It integrates your physical wellness data directly into Synapse to help you understand how your health impacts your work and cognitive performance.

## 2. Core Functionality: The Unified Health Hub

- **At-a-Glance Dashboard:** The core of the feature is a single, convenient dashboard that provides a clear, visual summary of all your key metrics. It will display daily and weekly trends to make tracking progress easy.
- **Seamless Device Integration:** The module will connect directly to health tracking apps and your favorite wearables to automatically sync your data into one location.

## 3. Data Sources (Inputs)

The dashboard will aggregate data from multiple sources:

- **Wearables:** Connects to popular wearables (e.g., smartwatches, fitness trackers).
- **Synapse Watch App:** Acts as a primary data source on Wear OS.
- **Robotics:** The Synapse Robot will function as a specialized sensor, using its motion tracking to monitor specific exercises (e.g., push-ups, squats, calisthenics) and provide performance analytics.
- **Manual Entry:** Users can manually log specific workouts to track fitness progress.

## 4. Key Metrics to Track

The dashboard will focus on metrics that are key to cognitive performance:

- **Activity & Fitness Tracking:**
  - Daily steps
  - Active minutes
  - Calories burned
  - Logged workouts
- **Detailed Sleep Analysis:**
  - Sleep stages (Deep, Light, REM)
  - A nightly "Sleep Score" to gauge mental readiness
- **Vitals:**
  - Heart Rate patterns (including resting heart rate)
  - Stress Levels

## 5. Integrations & AI Features

This data is designed to be _used_ by the `Synapse AI Agent` to provide actionable insights across the app:

- **Cognitive Performance Insights (Quests):** This is the key AI integration. The AI will correlate your `Health Stats` with your `Quests` productivity.
  - **Example:** "The AI notices that on days after your `Health Stats` show a 'Sleep Score' below 60, you complete 50% fewer tasks from your 'Deep Work' `Quests` collection".
- **Cognitive Performance Scheduling (Calendar):** The AI will use your health data to make proactive scheduling recommendations in your `Calendar` and `Sectograph`.
  - **Example:** "Your `Health Stats` show your focus drops after 3 PM. Your 'Thesis Writing' block is scheduled for 4 PM. **Would you like to move this block to your peak performance window tomorrow morning?**"
- **Activity-Based Nutrition Suggestions:** Based on your logged activities, calories burned, and stress levels, the AI will provide timely suggestions for food and water intake.
  - **Example:** "You just completed a 45-minute high-intensity workout. **Remember to rehydrate. I also suggest a meal with complex carbs and protein in the next 90 minutes to aid recovery.**"

## 6. Platform Availability

- **Desktop App:** **Read-Only Dashboard** (View all synced data and trends).
- **Web App:** **Read-Only Dashboard** (View all synced data).
- **Mobile App:** **Data Hub** (Manages connections and syncs data from wearables and health apps).
- **Watch App:** **Data Source** (Passively collects and syncs health data).
- **Robotics:** **Data Source** (Actively tracks and provides analytics for specific exercises).

---

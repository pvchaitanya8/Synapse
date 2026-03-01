## Recommended Tech Stack

* **Frontend (Web, Desktop, Mobile):** Next.js (React) + TypeScript
* **Desktop App Wrapper:** Tauri
* **Mobile App Wrapper:** Capacitor
* **Styling:** Tailwind CSS
* **Backend Framework:** Python with FastAPI
* **Database & Auth:** Supabase (PostgreSQL with real-time capabilities)
* **AI Stack:** LangChain, OpenAI/Gemini API, and `pgvector` for embeddings
* **Deployment:** Vercel (for Frontend) and Render (for Backend)


---

## Tech Stack Breakdown & Rationale

### Frontend (Surya's Responsibility)

* **Next.js (React) with TypeScript:** This is the foundation for your entire user interface. Surya will build the web app here. It offers a fantastic developer experience, server-side rendering for a fast initial load, and a massive ecosystem of libraries.
* **Tauri:** To create the **Desktop App** (macOS, Windows, Linux), Tauri will wrap the finished Next.js web application. It's more secure and lightweight than alternatives like Electron, using the system's native web renderer.
* **Capacitor:** For the **Mobile App** (iOS, Android), Capacitor will wrap the same Next.js web app. It provides excellent access to native mobile features (like notifications, camera) directly from your web code.
* **Tailwind CSS:** A utility-first CSS framework that will allow Surya to build beautiful, custom designs rapidly without writing a lot of custom CSS.
* **State Management:** Zustand or Redux Toolkit for managing complex application state.
* **Specialized Libraries:**
    * **Pages:** A rich text editor library like **TipTap** or **Lexical**.
    * **Canvases:** A library like **Tldraw** or **React Flow** for the mind-mapping/FigJam functionality.
    * **Knowledge Graph:** A visualization library like **D3.js** or **react-force-graph**.

### Backend, Cloud & AI (Chaitanya's Responsibility)

* **Python with FastAPI:** Python is the industry standard for AI work. **FastAPI** is a modern, high-performance web framework that's easy to learn and perfect for building the API that will power all of Surya's frontend applications.
* **Supabase:** This is your "Backend-as-a-Service" and will save you immense time.
    * **Database:** A full-featured **PostgreSQL** database.
    * **Authentication:** Handles Google Authentication and user management out of the box.
    * **Real-time Sync:** Provides real-time subscriptions, perfect for the cloud synchronization feature. When data changes in the database, the frontend can be updated instantly.
    * **Storage:** Manages file uploads for attachments, images, etc.
* **AI Stack:**
    * **LLM Provider:** **OpenAI API (GPT-4/3.5)** or **Google Gemini API** for the core conversational intelligence and text generation.
    * **Orchestration:** **LangChain** (or LlamaIndex) is a framework that makes it much easier to build complex AI workflows, such as connecting the LLM to your database, summarizing documents, and enabling the "Trust Through Citation" feature.
    * **Vector Embeddings:** Use **`pgvector`**, a PostgreSQL extension (available on Supabase), to store vector representations of your notes. This is the key to creating the semantic search and "Discover Hidden Connections" AI feature.
* **Deployment:**
    * **Vercel:** The perfect platform for deploying the Next.js frontend. It integrates seamlessly and offers a generous free tier.
    * **Render:** A simple, cost-effective platform for deploying your FastAPI backend as a web service.

---

## Feature-by-Feature Responsibility Matrix

This table breaks down who does what for each key feature of Synapse.

| Feature / Component | Key Technologies | Primary Responsibility | Notes & Collaboration |
| :--- | :--- | :--- | :--- |
| **User Management & Sync** | Supabase Auth, Supabase Realtime | **Chaitanya** | Chaitanya sets up Google Auth and database sync rules. Surya implements the login UI and subscribes to data changes on the frontend. |
| **Data Bank: Vaults (Pages & Canvases)** | Next.js, TipTap, Tldraw, FastAPI, PostgreSQL | **Surya** (Frontend), **Chaitanya** (Backend) | Surya builds the UI for the editor and canvas. Chaitanya designs the database schema and creates API endpoints (`/pages`, `/canvases`) for saving and retrieving data. |
| **Offline First & Local Vaults** | IndexedDB (`Dexie.js`), Tauri | **Surya** | Surya is responsible for storing data locally in the browser/desktop app using IndexedDB. He'll also need to build the logic to sync local changes with the backend when online. Chaitanya's API needs to handle potential data conflicts. |
| **Knowledge Graph** | `react-force-graph`, FastAPI | **Surya** (Frontend), **Chaitanya** (Backend) | Chaitanya creates a single API endpoint that provides the node and link data. Surya implements the interactive visualization on the frontend. |
| **RIT Cards (Read-it-Later)** | FastAPI, `BeautifulSoup` (for scraping) | **Chaitanya** | Chaitanya builds the backend logic to fetch a URL, clean the HTML, and save the content. Surya builds the UI to display the cleaned articles. |
| **Chrono View (Calendar)** | Google Calendar API, Next.js | **Chaitanya** (Backend), **Surya** (Frontend) | Chaitanya handles the secure server-side integration with the Google Calendar API (OAuth 2.0). Surya builds the calendar and Sectograph UI, fetching event data from Chaitanya's API. |
| **Quick Capture & Inventory** | Tauri (Global Shortcut), Capacitor (Native Share) | **Surya** | Surya implements the UI and the logic for capturing text, voice, and images, and creating the global shortcuts for the desktop app. |
| **Synapse Lens (Text-to-Speech)** | Web Speech API, Tauri | **Surya** | The browser's built-in `Web Speech API` can handle the core TTS functionality. Surya will implement the UI for screen snipping and playback controls. |
| **Quests (Task Management)** | Supabase Realtime, FastAPI | **Chaitanya** (Backend), **Surya** (Frontend) | Chaitanya builds the logic for parsing markdown tasks and creating the database entries. Surya builds the UI for the "TO DO" interface. Real-time updates via Supabase are key here. |
| **AI Agent (The Core AI)** | FastAPI, LangChain, OpenAI/Gemini, `pgvector` | **Chaitanya** | This is Chaitanya's main focus. He will build all the AI logic, RAG pipelines, and API endpoints for the agent. |
| **AI Agent Interface** | Next.js, React | **Surya** | Surya builds the chat interface, voice input controls, and the UI for displaying the AI's responses with citations. |
| **Cross-Platform Apps** | Tauri, Capacitor | **Surya** | After the web app reaches a mature state, Surya will be responsible for packaging it for desktop, mobile, and creating the browser extension. |
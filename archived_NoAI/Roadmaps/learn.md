## Chaitanya's Learning List (Backend & AI 🧠)

Your goal is to build the powerful, intelligent engine that runs the entire Synapse ecosystem.

* **Master FastAPI**: Learn to build fast, modern APIs with **Python**. Focus on `async` operations and using **Pydantic** for data validation.
* **Learn Supabase**: This will be your all-in-one backend solution.
    * **PostgreSQL**: Get comfortable with SQL basics.
    * **Auth & Security**: Implement Google login and master **Row Level Security** to ensure user data is private.
    * **Real-time**: Understand how to use its real-time capabilities to instantly sync data across devices.
* **Build the AI Stack**: This is your core responsibility.
    * **LangChain**: Learn this framework to connect your AI to your database and build intelligent workflows.
    * **RAG Pipeline**: Master **Retrieval-Augmented Generation**. This involves using **`pgvector`** to turn notes into searchable vectors so your AI can find and cite information directly from a user's vault.
* **Deploy to the Cloud**: Learn how to deploy your FastAPI app on **Render** and manage your project's environment variables and secrets.

---

## Surya's Learning List (Frontend & UI/UX ✨)

Your goal is to create a beautiful, unified user experience that works seamlessly across web, desktop, mobile, and watch.

### Core App (Web, Desktop, Mobile)

* **Master Next.js**: Go beyond basic React. Learn the **App Router**, Server-Side Rendering (SSR), and state management with **Zustand** or Redux Toolkit. A strong grasp of **TypeScript** is essential.
* **Specialize with Libraries**:
    * **Text Editor**: Learn **TipTap** to build the Notion-style pages.
    * **Canvas**: Use a library like **Tldraw** or **React Flow** for the mind-mapping feature.
    * **Offline Storage**: Master **IndexedDB** (using a library like `Dexie.js`) to make the app work offline.
* **Embrace Cross-Platform**:
    * **Tauri**: Learn how to wrap your finished web app into a lightweight desktop application 🖥️.
    * **Capacitor**: Learn to package the same web app for iOS and Android, and how to access native mobile features 📱.

### Watch App (Wear OS)

This requires a separate, native skillset since the web-based approach won't work here.

* **Learn Kotlin**: This is the primary language for Android/Wear OS. Focus on its core syntax and **Coroutines** for asynchronous tasks.
* **Build with Jetpack Compose**: Learn this modern, declarative UI framework. It's conceptually similar to React and is the standard for new Wear OS apps.
* **Master Wear OS APIs**:
    * **Data Layer API**: Learn how to sync data between your main phone app and the watch app ⌚.
    * **Watch Face API**: This is crucial for building the custom **Sectograph** watch face.
* **Use Android Studio**: Get comfortable with the official IDE for building and testing your watch app.
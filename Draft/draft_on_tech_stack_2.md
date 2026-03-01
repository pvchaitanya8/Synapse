# Synapse: Technical Architecture & Stack Documentation

## Executive Summary

Synapse is an intelligent workspace and sidekick designed to support users through every stage of their research thesis. It operates on a **Backend-For-Frontend (BFF) Architecture** , providing a strict offline-first environment for the Desktop App and a thin-client experience for the Mobile App. The system utilizes a **Hybrid AI Model** featuring both local desktop processing for private data and cloud processing for synced modules.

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


* **Vector Database: PostgreSQL with pgvector**
Stores mathematical embeddings of text to support rapid semantic search and AI retrieval for cloud-synced notes and tasks.
* **Caching & Message Broker: Redis**
Acts as the in-memory message broker for Celery workers and provides high-speed caching for real-time synchronization.
* **Glue between Cloud & Local: SQLModel**
Provides a unified ORM (Object-Relational Mapping) layer to define data schemas once and deploy them seamlessly to both the cloud PostgreSQL and local SQLite databases.
* **Object Storage: Cloudflare R2 / AWS S3**
Required to store user file attachments (up to 10 MB) and photos captured via the Quick Capture module.



## 3. Artificial Intelligence (AI) Stack

Synix operates as an autonomous agent capable of multi-step execution across all modules.

* **AI Orchestration:**
* 
**LangGraph:** Powers the stateful, multi-agent workflows, allowing Synix to execute complex, chained commands that span multiple modules.


* **LiteLLM:** Acts as the universal routing layer to dynamically switch between cloud and local LLMs based on task privacy requirements.
* **Instructor:** Enforces strict structured outputs (JSON) from the LLMs to ensure AI-generated data (like Quest creation) perfectly matches the database schema.


* **Knowledge Retrieval & Memory:**
* **LlamaIndex:** Manages the ingestion and indexing of complex documents and hierarchical data within the Vaults.
* 
**GraphRAG:** Builds a visual Knowledge Graph that shows connections between Pages and Canvases.




* **Local AI Engine (Desktop Only):**
* **Ollama / llama.cpp:** A local inference and acceleration layer running as a sidecar service. It enables Synix to leverage the host machine’s GPU for automated deployment and execution of local LLMs, advanced RAG pipelines, and analytical workloads, ensuring all data processing remains on-device without cloud transmission.

* **Models:** Uses Small Language Models (SLMs) like **Gemma 3 (4B)** and **Phi-4 (14B Quantized)** optimized for consumer GPUs (e.g., RTX 4050).


* **Cloud AI Engine:**
* 
**Gemini / OpenAI / Anthropic:** Heavyweight models used for processing cloud-synced modules (`Quests`, `Calendar`, `Quick Capture`) to act as a convenience layer.




* **Traditional NLP & Utilities:**
* **spaCy:** Handles lightweight text parsing, keyword extraction, and intent recognition.
* 
**Whisper.cpp:** Provides fast, local auto-transcription for voice memos captured in the Quick Capture module.


* 
**PaddleOCR:** Powers the Image-to-Text extraction from photos and captured images.




* **Guardrails:**
* 
**Guardrails Rules & Agent:** Ensures the AI outputs remain safe, deterministic, and strictly within the user's defined privacy settings (respecting the "Exclude from AI" toggle).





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
